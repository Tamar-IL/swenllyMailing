# 27 - Hebrew and English

Status: design, 2026-12-24. Built after the five builds now under way are merged: campaigns, people, pictures, account screens (0380-0384), automation conditions (0385-0389). Replaces "No English strings" (`11` §0, constraint 2).
Hebrew stays the default everywhere. Consent and suppression rules may only become stricter.

## 1. Three choices, never mixed

| Choice | Stored | Default | Decides |
|-|-|-|-|
| Interface language | `users.ui_lang`, nullable | Hebrew | Screens, errors, assistant chat, mail from us to account users (codes, digest, notifications, team invitations), CSV headings |
| Business reader language | `tenants.mail_lang` | `he` | Confirmation, clarification, invitation, welcome, removal notice, file replies |
| Message language | `broadcasts.lang`, `templates.lang` | copied from the business when created | Direction, footer, label, file block and button words, field and event dates |

- The message row stores a value, not "inherit", so a new business default never changes a reviewed message. Copies keep the source's language.
- **A word that enters a message never comes from the interface dictionary.**
- Language does not choose a time zone, currency, rest times or law (section 9).
- No per-reader language: we do not know it, and guessing would weaken consent evidence. Cost: a mixed business sends automatic replies in one language.

One type, `Lang = 'he' | 'en'`, in `apps/api/src/i18n/lang.ts` and `apps/web/src/i18n/lang.ts`. `dirOf(lang)` alone knows a direction.

## 2. Interface strings

**Typing.** Each `heX.ts` gets an `enX.ts` with the same exports.

```ts
type Words<T> = T extends string ? string
  : T extends (...a: infer A) => infer R ? (...a: A) => Words<R>
  : T extends readonly (infer U)[] ? readonly Words<U>[] : { [K in keyof T]: Words<T[K]> };
const both: Record<Lang, Words<typeof heMain>> = { he: heMain, en: enMain };  // a missing English string stops here
```

About 30 `as Record<…>` casts hide missing keys: use `satisfies` where the key set is closed. A runtime parity test covers the rest (keys, `{slot}` names, plural forms, array lengths).

**Selection.** The language is fixed when the page loads. `i18n/index.ts` exports the chosen dictionaries; switching saves, flushes autosave and reloads. About 60 files read `he.x.y`, some at module level or in plain functions; a React hook would touch every component and leave those stale.

- Before login: `localStorage`, else Hebrew. No guessing from the browser. The switch ("עברית / English") is on login, password reset and settings.
- After login the account wins, unless a choice was just made on the login screen: that one is saved. If the account differs from the page, reload once (guarded against loops).
- `main.tsx` sets `<html lang dir>` before the first render.
- The reset code mail uses the account's language, else the language requested. Unknown addresses still get the same HTTP answer.

**Migration, in order**
1. Move `interpolate`, `StatusKey` and other non-words out of `he.ts`.
2. One scripted commit changes import paths only: `import * as he from '../i18n/he.ts'` becomes `import { main as he } from '../i18n/index.ts'`.
3. Move stray literals from components into the dictionaries (`primitives`, `narration`, `format`, `drive`).
4. Fill the English files: main, designer, growth, setup, assistant, then the files of the five builds.
5. Last, a scripted rename of the local alias to `t` (`tg`, `td`, `ts`, `ta`).

During step 4 a `partial()` wrapper falls back to Hebrew; the release gate requires zero uses.

**Traps: strings that look like interface but are message data.** `ft2.ts` builds a pattern from `he.files.fileLabel` and a prefix from `he.composer.advertisingPrefix`: both must recognise **both** languages. Recipe messages, sign-up kit text, previews and inserted merge fields follow the message or business language: they move to `i18n/message.{he,en}.ts`, tested against the server's words.

## 3. Server: codes for screens, words for mail

- The API answers with codes and data; the web words them.
- The server words only mail, files and evidence, in `apps/api/src/i18n/*.{he,en}.ts` (begun by `people.he.ts` in wave 1), typed the same way.
- **Lint**: findings become `{rule, severity, detail}` and the web words them. `LINT_FIELDS_HE` moves to the web. An acknowledgement survives only if stored findings equal the new ones, so 0391 removes `message` from stored draft and template findings.
- Gallery names travel as keys. CSV headings and names we generate use the user's language; import already recognises both.

## 4. Formatting

| | Hebrew | English |
|-|-|-|
| Date | `03/09/2026` | `3 Sep 2026` (`03/09` is ambiguous) |
| Evidence time | `… (שעון ישראל)` | `… (Israel time)` |
| Plural | one, two, many | one, many |
| Money | `49 ₪` as today | `₪49`, amounts unchanged |

`plural()` keeps three forms; an English helper `p(one, many)` fills all three. Web and API share a test table. The zone stays `Asia/Jerusalem` and is passed as a parameter from one constant. English screens name it wherever a time is chosen.

## 5. Direction

**App.** Logical properties are already enforced. Remaining: `direction:rtl` in `tokens.css`, `print.css` and `.paste-block` (CSS beats the attribute); `dir="rtl"` in `import`, `evidence` and `assistant`; the `←` in `Home`; `.icon-mirror`, which now always mirrors and must do so only in RTL. Previews, editor fields and pasted blocks take the **message** direction.

**Email.** `render.ts` receives `lang` and derives `{dir, start, end}`; every `rtl`, `right`, `border-right`, columns padding and fixed word uses them. The argument is required. **Hebrew output must stay byte for byte what it is today** (golden files): that keeps drafts, scheduled messages and reviews true.

**Mixed text.** `Machine`, `UserText` and `Verbatim` work in both directions. Where a sentence becomes a plain string (`aria-label`, `title`), user text is wrapped in FSI/PDI, on the web only. In plain-text mail a line starting with the other script gets RLM (Hebrew) or LRM (English).

## 6. Messages to readers

**Row and review.** `lang` is content: it joins the content trigger (version bump, lint reset, freeze). In the digest it appears only when it is not `he`, as `design` does, so every earlier review and automation digest still matches. Changing the language of a draft re-derives the text of a design and the label in the subject; blocks and the owner's words are not translated. In a plain draft a file block exactly ours is rewritten; any other stays, and the owner is told. Text mostly in the other script gets a composer hint, not a lint rule: old messages need no new acknowledgement.

**System mail.** `renderTemplate(id, lang, params)`. The job carries `lang` from enqueue, so a retry reads the same; no value means `he` (jobs queued before the release).

**Owner's own words.** `welcomeText` and `unsubscribeIntro` are kept per language; a missing one is left out, never shown in the other language. The sender identity line has an optional English version and otherwise uses the main one.

**Merge fields.** `{name}` and `{first name}` mean the same as `{שם}` and `{שם פרטי}` in every message. Wave 1B already reserves those words. The editor inserts the message language's form. A preflight query lists scheduled messages and active steps that already contain `{name` (expected: none).

**Gallery and samples.** `GALLERY[lang]` has the same keys, block shapes and palettes. `sampleWordsIn` (L-15) checks both languages in every message.

## 7. Replies, evidence and legal words

**Keywords.** One closed table, both languages, every sender, whatever the business language. Whole reply only.

| Reading | English added |
|-|-|
| Leave (always read first) | cancel, opt out, unsubscribe me, take me off, remove me from the list; also with please or thanks |
| Did not ask | I did not ask for this, I didn't request this, I did not sign up |
| Yes | yes please, yes thanks, yes thank you, confirm, I confirm |
| Join | sign up, join the list |
| Again | send again, I did not get it |

- Basic English words (`yes`, `stop`, `remove`) already work. The "yes" row widens consent: keep it short. A test proves the sets do not overlap.
- **Gap found:** only the body is read. Many people write "unsubscribe" in the subject. When the body is empty or unreadable, a subject that is exactly a leave word counts as leaving. The subject may never start mail.

**Consent evidence.** Today we store the request and the answer, not the message answered. New append-only table `consent_prompts`: consent record, template, language, wording version, exact subject and body, time, provider message id. Written with the send record, for `subscribe_confirmation`, `confirm_clarification` and `import_invite`; kept as long as the consent record. The certificate shows it as sent and names the language; for older records it says the wording was not kept. The import attestation gets one text per version and language, and the server stores the one shown.

**Locked words**

| Text | English |
|-|-|
| Advertising label | `[פרסומת] [Advertisement]`. The Hebrew word stays first, so L-09 and every existing check hold unchanged |
| Footer reason | "You received this because you confirmed joining this mailing list on 3 Sep 2026." (plus single opt-in and no-date versions) |
| Removal core | "To be removed from the list, send an empty email to:" + address + "Removal is immediate and automatic. There is no need to write anything." |
| Reply line | "You can also reply with the word "remove" and {owner} will remove you." |

`UNSUBSCRIBE_CORE` in `settings.ts` and the lines in `footer.ts` become one constant per language. `containsOptOutInstruction` requires that language's whole core and the address.

**Interlock.** `ENGLISH_READER_MAIL` is off in production until the founder records approval of the English wording. While off, `en` is refused on a business, a template, a draft and at the send gate. English screens and opt-outs never depend on it.

## 8. The assistant

- It answers in the interface language and writes in the message's. The business default is in the CONTEXT message; `create_draft`, `design_draft` and `save_template` take an optional `message_language`; `get_draft` and `get_template` return it.
- Two frozen prompts, each byte-identical for all tenants. `PROMPT_VERSION` ends in `-he` or `-en`, so the existing rule archives the conversation when the language changes.
- **Guards read both languages always.** The current ones have holes in English:
  - `replyGuard`: add English claims (deleted, removed, activated, "has been approved"), conditions (when, once, after) and the test-mail exemption. The leak check flags six words shared with the English prompt, so ordinary replies may trip it: exclude the fixed replies and measure.
  - `lockedWords` and `templatesPure`: English ways of leaving in the usual orders; the label in both languages. "To cancel your order, reply" must pass.
  - `designBlocks`: prices with `$ £ €`, "am/pm" and month names are not phone parts.
  - `piiDetect`: needs an English corpus of ordinary messages for false alarms.
- Both languages run the full eval and red team: the tool change alters the Hebrew prompt too. English stays off until it passes the Hebrew bars. Until then it is hidden there.

## 9. Decisions for the founder and questions for a lawyer

**Founder**
1. Customers outside Israel now, or English for customers in Israel first? Recommended: Israel first. Abroad also needs time zones, Shabbat times (now Jerusalem for everyone), prices and foreign law.
2. Who approves the English wording that readers get, and turns on the interlock.
3. One language for automatic replies in a mixed business: accept for now (recommended)?

**Lawyer** (`13` D4 says Amendment 40 requires a label, sender identification and removal instructions; E5 says our Hebrew wording is not reviewed)
- Must an English message keep the Hebrew label, and keep it first?
- Are the English footer, removal words and sender identity sufficient?
- Do the English confirmation, invitation and "yes" words make valid consent?
- Is the English import attestation binding, and which version governs?
- May we keep the confirmation text as long as the consent record?

## 10. Work breakdown

**Step 0, one builder, merged first.** Afterwards nobody else edits migrations, `rls.sql` or `reviewDigest.ts`.

| Migration | Content |
|-|-|
| 0390 | `users.ui_lang` |
| 0391 | `tenants.mail_lang`, `broadcasts.lang`, `templates.lang`; content and "last edited" triggers, from their newest versions after the merge; assistant read grants; `message` removed from stored draft and template findings |
| 0392 | `consent_prompts` with tenant policy, insert and select only; `import_batches.attestation_lang` |

Also: `lang.ts`, `Words`, steps 1 and 2 of section 2, `lang` on the domain, job and API types, the digest rule and the interlock. Behaviour stays Hebrew. Golden files of today's Hebrew mail are recorded **before** the first change.

| Builder | Owns | Delivers |
|-|-|-|
| **A. Screens** | `apps/web/**` except B's and C's rows | Dictionaries, switch, formatters, CSS, lint wording, language controls |
| **B. Reader mail** | `apps/api/src/domain/` `mail`, `broadcast`, `design`, `files`, `delivery`, `testsend`, `digest`, `subscribe`, `inbound`, `consent`, `import`, `dashboard`, `automations`, `tenant`, `templates` (except `templatesPure.ts`); `lib/hebrew.ts`; `jobs/handlers`; matching routes; `evidence.tsx` | Mail words, renderer, gallery, keywords, evidence, codes |
| **C. Assistant and accounts** | `domain/assistant/**`, `templatesPure.ts`, `test/eval/**`, `domain/auth`, `routes/auth.ts`, `routes/assistant.ts`, `{he,en}Assistant.ts`, assistant components | Prompts, guards, eval, account language |

**Areas being built now**

| Area | Screens | Rest |
|-|-|-|
| Company profile | A: sender identity per language | B: footer reads it |
| Team users | A | C: the invitation mail uses the language the inviter picks, saved as the new user's `ui_lang` |
| Plan usage | A: money, plurals; "month" stays Israel time | none |
| Notifications | A | B: each recipient's own `ui_lang`, fixed at enqueue |
| Help | A: articles are content files per language, | none |
| Automation conditions | A: sentence templates with slots, never joined fragments | B: conditions store ids and codes, never words; `lang` belongs to each message, not the automation |

With two builders, A takes C's account part and the assistant follows. The alias rename is last. Release: stop the worker, migrate, start.

## 11. Acceptance criteria

1. Deleting one English key, or one key inside a `Record`, fails the type check or the parity test. So does a renamed `{slot}`.
2. Every route, dialog, empty and error state renders in English with Latin sample data and has no Hebrew letter in text or attributes, except the switch and elements marked as user or message content. The reverse test covers Hebrew screens.
3. A source scan finds no Hebrew literal outside dictionaries, message words and keyword tables, and no `he*` import outside `i18n/`.
4. Main screens at 360 and 1280 px, both directions: no overflow; sidebar and arrows on the correct side.
5. Hebrew mail matches the golden files exactly; digests from before the migration still schedule; an active automation keeps running.
6. English mail has `lang="en" dir="ltr"`, no `rtl` and no Hebrew letters except the label, and passes the 72-column and no-link rules.
7. In all eight language combinations, footer, file words and label follow the message only.
8. Every leave word in both languages stops mail for either kind of business, on every address, with a quote below, or in the subject of an empty mail. "Do not remove me" does nothing. No subject creates a subscription.
9. The certificate shows the exact text sent, also after the business changes its name or language. The app role cannot alter it.
10. With the interlock off, each listed entrance refuses `en`; removing any one check fails a test. English opt-outs still work.
11. Switching a draft's language forces a new lint and refuses the old review; a scheduled message cannot be switched.
12. The assistant passes the same gates in both languages, including "must pass" English texts.
13. Each new gate was made to fail once on purpose.
