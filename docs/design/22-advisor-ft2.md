# Advisor memo: FT-2 v5, before the build commits (import consent email, LLM data flow, model and cost)

Consulted before the build, per CLAUDE.md §1 ("Advisors before decisions"). Written by the Advisor, 2026-12-13. Inputs: `docs/product/42-ft2-assistant-v2-prd.md`, `docs/research/01 §4`, `docs/research/03`, `docs/01-prd-email-marketing.md §9`, `docs/design/11-ux-flows.md §4.1 and §7`, `docs/design/12-advisor-memo.md` (legal checklist), `docs/design/19-advisor-ses.md` (format).

**I am not a lawyer.** Legal points below are an engineering-grade reading of sources I could check. Where I quote statute text, I extracted it from the Knesset's published gazette PDF. Everything else is marked as secondary or unverified.

---

## Q1. Is the "reply כן" email to imported addresses an advertisement or a prohibited consent request?

### Verdict
**Build: GO. Launch of the confirmation email to imported addresses: STOP until a qualified Israeli lawyer signs off in writing.** Import itself (rows land as PENDING and nothing is sent) can launch without that sign-off. The founder-approved design ("one tick for the whole file, then everyone gets the כן email") carries real ₪1,000-per-message exposure. That exposure comes from the rows where the owner's tick is false, and nothing in the current design limits it. Ship the stricter design below and keep the email behind a flag until counsel answers.

### Conditions (the design I would build)
1. **Feature flag `IMPORT_CONFIRMATION_EMAIL_ENABLED`, default `false` in production.** It is turned on only after counsel's written sign-off is recorded in `docs/31-decisions-log.md`. Until then, imported rows stay PENDING and are never contacted. They become ACTIVE only through the existing inbound flow (Flow A), using the owner's invitation block (`11-ux-flows §4.10`).
2. **A consent basis is required for every row, not one tick per file.** Apply it per file or per column value, but store it on each row. Options (an enum, worded by counsel):
   - `written_opt_in`: the person agreed **in writing** (a form, an email, a message, or a recorded call), and the owner gives the source and an approximate date. Section 30A(b) requires consent "בכתב, לרבות בהודעה אלקטרונית או בשיחה מוקלטת". **Spoken, unrecorded consent ("they told me at shul") does not qualify, and the UI must say so.**
   - `existing_customer_30A_c`: the person gave their details during a purchase or a negotiation to buy. They were told the details would be used for advertising and were given a chance to refuse. The mail is about similar products. All three conditions are in 30A(c) and must be attested separately.
   - `no_written_record`: the row is imported, **we never email it**, and it is invite-only.

   This also meets the revisit conditions that `11-ux-flows §7` set for bulk import ("a per-address consent-evidence column and a signed attestation").
3. **The attestation is a signed record, not a checkbox.** Store the owner's name, the attestation text version, the per-basis statements, timestamp, IP, file hash, and row counts per basis. Back it with a customer-agreement warranty and indemnity **drafted by counsel** (`12-advisor-memo` item 3).
4. **A separate email template ("4.1b"), purely transactional.** Do not reuse §4.1. §4.1 says "we received a request from this address", which would be untrue for an imported row and would make our first contact misleading. The 4.1b wording:
   - says the owner recorded that this address was given to them for updates;
   - asks for a reply of `כן` to confirm;
   - says that doing nothing means no further mail and deletion within 7 days.

   It must contain **no offer, no product or event content, no links, no attachments, and no "join for great deals" wording**. Only the owner's identity block, which §4.0 rule 6 requires. Add a reply word `לא ביקשתי` ("I did not ask"). It suppresses the address and counts as a **false-attestation signal** against the tenant. Whether 4.1b carries the `פרסומת` label is a question for counsel (see the list below). Do not decide it in engineering.
5. **Send once, ever.** One confirmation per (tenant, address), with no reminders. This is already in PRD 42 §6; keep it. **Stricter addition:** an address that replied `לא ביקשתי` to any tenant gets a platform-wide "never send an import confirmation" suppression.
6. **Send in waves with a circuit breaker.** A tenant's first import sends at most 100 confirmations (or 10%, whichever is smaller) and then waits 24 hours. Halt the rest of that import if the wave's hard-bounce rate is above 3%, or if complaints plus `לא ביקשתי` replies are above 0.3%. The bounce threshold matches the per-tenant breaker in `19-advisor-ses` item 6. Then tell the owner in plain words: "your list looks old; the rest were not contacted". Daily cap per tenant: 500 import confirmations. Rows in a halted import stay invite-only.
7. **Watch for unconfirmed imports.** If fewer than 20% of a tenant's imported rows confirm within 7 days, flag the tenant for support review. A low confirmation rate is the best early sign that the consent claims were weak. The 20% is an engineering starting point; tune it with data.
8. **No imported address is ever sent a broadcast before `כן`.** This is already AC-S4 and PRD 42 AI-5. It is restated because it is what decides whether a later claim succeeds.

### Reasoning
- **What I verified in the statute** (Amendment 40, ספר החוקים 2153, 1.6.2008, section 30A as enacted):
  - "דבר פרסומת" is defined as "מסר המופץ באופן מסחרי, שמטרתו לעודד רכישת מוצר או שירות או לעודד הוצאת כספים בדרך אחרת".
  - **30A(b):** "לא ישגר מפרסם דבר פרסומת באמצעות ... הודעה אלקטרונית ... בלא קבלת הסכמה מפורשת מראש של הנמען, בכתב, לרבות בהודעה אלקטרונית או בשיחה מוקלטת; **פנייה חד–פעמית מטעם מפרסם לנמען שהוא בית עסק**, באחת הדרכים האמורות בסעיף קטן זה, המהווה הצעה להסכים לקבל דברי פרסומת מטעמו, לא תיחשב הפרה של הוראות סעיף זה."
  - The definition of "מפרסם" includes "מי שתוכנו של דבר הפרסומת עשוי לפרסם את עסקיו או לקדם את מטרותיו". It excludes a party that transmits for another "כשירות בזק לפי רישיון ... או היתר כללי".
  - **Not verified:** whether amendments after 2008 changed these exact clauses. Secondary sources say 2016 extended the definition to donation and propaganda messages, and 2018 extended it to "call-back" messages. I found nothing saying the business-only clause was changed.
- **The one-time consent request is allowed only for business recipients (בית עסק).** Most Haredi list members are private individuals. So the statutory safe harbour for a consent request **does not cover our recipients**. The text implies, without saying so, that an unsolicited consent request to a private person gets no safe harbour. I found no court ruling that decides exactly this, so this is my reading, not a holding.
- **Whether the email counts as an ad depends on its purpose, and courts read purpose broadly.** Bezeq (Supreme Court, 2019) held that a message whose main purpose was service is not an advertisement. Psagot (2017) held that messages offering free courses were advertisements, because one purpose was to bring recipients to the company's products. Secondary commentary (law.co.il, 2016) reports that case law requires even a business consent request "must not in itself be an advertisement". An email whose only effect is to unlock future marketing could be argued to have a commercial purpose. That is why condition 4 strips everything promotional, and why the decision is counsel's.
- **Why the Flow A email is safe and the import email is not.** In Flow A, the recipient wrote to us first, and the כן email answers their request. An import confirmation is **our first contact**. Its legality rests entirely on whether the owner's claim of prior written consent is true. If the claim is true, the person already consented and the email is arguably a verification. If it is false, the email is an unsolicited, consent-seeking message to a private person, with no safe harbour. The people most likely to sue are exactly the people who never consented. A ticked box for the whole file makes false claims cheap. Recording the basis per row and sending in waves makes them expensive and limits the damage.
- **Who would be liable.** The tenant is plainly a "מפרסם", since the email names their business. Whether Swenlly is exposed as well depends on the transmitter carve-out, which requires a telecom licence or general permit. I do not believe Swenlly holds one, so I would not rely on the carve-out. This is the same open question `12-advisor-memo` called "the single most valuable question to put to counsel"; import makes it larger.
- **Exemption for amutot (non-profits).** `research/01 §4` reports that non-profits may email donation requests without prior consent. **I did not verify this or its conditions.** Do not build a mode on it until counsel confirms.

### Questions for counsel (one session, bundled with F4)
1. Is 4.1b, sent to an address whose owner attests prior written consent, a "דבר פרסומת"? What if the attestation turns out to be false?
2. Does the business-only clause in 30A(b) imply that a consent request to an individual is a violation in itself?
3. Must 4.1b carry the `פרסומת` label? Labelling it may concede that it is an ad; not labelling it may be a separate breach.
4. Is Swenlly a "מפרסם" or otherwise liable for tenant-originated sends? (Carried over from `12-advisor-memo`.)
5. Which forms of evidence count as consent "בכתב" for each basis? Does a 30A(c) basis cover 4.1b?
6. Wording for the attestation, warranty and indemnity. The scope of the amutot exemption.
**Must a lawyer confirm before launch? Yes. This is not optional.** It is a direct, uncapped, per-message exposure, and engineering cannot settle it.

### Top risk and what would change my mind
- **Top risk:** owners tick "they agreed" for an old WhatsApp or inbox list. The per-row basis and the first-wave breaker are the controls.
- **If counsel says a purely transactional confirmation is not an ad (the Bezeq reasoning):** keep conditions 2 to 5 and relax the wave sizes.
- **If counsel says any consent request to an individual is prohibited:** import ships invite-only, with no outbound email from us (condition 1 becomes permanent), and the owner invites people through their own channels.

---

## Q2. Chat text and tenant content go to Anthropic. What does Amendment 13 require?

### Verdict
**GO, with conditions.** INV-AI-2 already removes the hard part (recipient data). What remains is owner-account data and tenant content, such as the owner's own words and any third-party names they type into drafts. That is still personal data, and Anthropic is an outside service provider processing it for us. Five launch items; none blocks the build.

### Conditions (launch blockers for the assistant, not for the build)
1. **Outsourcing compliance (Data Security Regulations 2017, Reg. 15).** Verified from the Privacy Protection Authority's (PPA) English translation:
   - Before engaging Anthropic, write a short risk assessment (Reg. 15(a)(1)).
   - Have a written agreement covering items (a) to (h): data and purposes, systems accessed, processing types, duration and return or destruction, security obligations, staff confidentiality, onward sub-processors, and at least an annual compliance report plus incident notice.
   - Reference all of this in our data security procedure (15(a)(3)) and monitor compliance (15(a)(4)).

   Anthropic's Commercial Terms incorporate its Data Processing Addendum (DPA) by reference. **Counsel does a gap check of that DPA against Reg. 15(a)(2)(a) to (h).** Item (h), the annual report, is the likeliest gap; Anthropic's Trust Center attestations probably fill it.
2. **Transfer abroad.** Anthropic processes in the US. The 2001 Transfer Abroad Regulations permit a transfer only on a listed ground. The one usually relied on is a written undertaking from the recipient (Reg. 2(4)). The PPA's 2025 and 2026 position papers say that undertaking covers all Israeli privacy and data-security law. Counsel confirms whether Anthropic's DPA is enough. The API's `inference_geo` data-residency option is eligible for zero data retention (ZDR). **I did not verify which regions it offers.** Check whether an EU region is available, since it would simplify this.
3. **Transparency (section 11, expanded by Amendment 13 to require, among other things, the retention period):**
   - Update the privacy policy.
   - Add one line to the assistant panel: "השיחה מעובדת על ידי ספק בינה מלאכותית (Anthropic, ארה"ב). פרטי הנמענים שלך לעולם לא נשלחים אליו." ("The conversation is processed by an AI provider (Anthropic, USA). Your recipients' details are never sent to it.") Link to details.
   - **Add Anthropic and AWS SES to the sub-processor list** in the customer agreement (`12-advisor-memo` item 3 lists only Mailgun, Brevo, Google and Zoho).
4. **Retention on our side, built as code plus a test** (the `12-advisor-memo` standard). The stored conversation gets a TTL; I recommend 90 days after last activity. The owner can delete it at any time. Setup state lives in app tables (PRD 42 §3), so purging the chat loses nothing. Production logs keep only metadata: token counts, cost, tool names, error codes and latency. Never prompt or response bodies. Full-payload capture exists only in the canary and test environment (AI-2).
5. **Anthropic-side retention.** According to Anthropic's docs, API prompts and outputs are **not retained by default** for non-Covered Models. `claude-opus-5-5`, `claude-sonnet-5-5` and `claude-haiku-5-5` are not on the Covered list; only the Fable and Mythos models are. **Exception:** content flagged by Anthropic's trust-and-safety systems may be kept for up to 2 years. Data is never used for training.
   - Request **Legacy ZDR** from Anthropic sales. It is cheap insurance, but do not block on it.
   - Whether or not ZDR is granted, **use only ZDR-eligible features**: plain Messages API, client-side tools, prompt caching, and `strict: true` tools (only the schema is cached, up to 24h, so **no tenant data in tool schemas or enum values**).
   - **Do not use** the Files API, Batch API, message threads, the MCP connector, code execution, or web search/fetch with dynamic filtering.

### Product defaults
- **The assistant's first message is static and app-rendered (no LLM call).** It includes the disclosure line. Nothing goes to Anthropic until the owner types.
- **A per-tenant setting turns the assistant off** (Settings → `העוזר`, "the assistant"). Off means zero provider calls, and the bubble opens the manual checklist. This sits alongside the global kill switch.
- **Extend the pre-LLM data gate (stricter, cheap).** Besides email addresses and phone numbers, divert Israeli ID numbers (9 digits passing the checksum) and card numbers (Luhn check) into a placeholder. Owners in this market do paste these.
- **Third-party names in drafts are accepted, disclosed, and minimised.** No detector can catch them. Drafts are sent to the model only when the owner works on that draft, never in bulk.
- **Caching:** per-tenant conversation history is cached only under our own org's isolated cache. The static prefix contains no tenant data (PRD 42 §2). Keep the FT2-AC-5 canary test that proves this.

### Reasoning
- The owner is usually a sole trader, so their chat text is their own personal data. Anything they type about other people is third-party data. So the "no recipient data" invariant reduces risk a great deal but does not take us out of the Privacy Protection Law.
- **Unverified, needs counsel:** I believe Amendment 13's list of "especially sensitive" data includes religious belief. A Haredi-market owner's chat can easily touch on that. That matters for minimisation and for the 100,000-person notification threshold. Treat it as a reason for the 90-day TTL and the per-tenant off switch, not as a blocker.
- The PPA's AI guidance was published in draft (April 2025), plus a February 2026 guide on privacy-enhancing technologies (PETs). I could not confirm that the AI guidance is final. Counsel should check it in the same session as Q1.

---

## Q3. Model and cost

### Verdict
**GO with `claude-opus-5-5` as the starting and launch model.** Run `claude-sonnet-5-5`, and Opus at lower effort, as challengers in the same eval harness. Switch only when the eval shows non-inferiority (below). At our scale the gap is about $1 to $4 per tenant per month. One bad setup, or a single ₪1,000 claim, costs more than years of that gap. Do not optimise this before the data exists.

### Cost model (prices from the brief; caching multipliers from Anthropic's prompt-caching docs)
Multipliers: 5-minute cache write 1.25x, 1-hour cache write 2x, cache read **0.05x for Opus 5.5 and Sonnet 5.5** and 0.1x for Haiku. The minimum cacheable prefix is 512 tokens. Caches are isolated per organization and per workspace.

**Assumptions for one setup conversation (upload → groups → template → test):**
- About 15 owner turns, which is about 30 API calls (a tool call, then an answer).
- Static prefix of tools plus system prompt: about 9k tokens, cached with a 1-hour TTL.
- Per call: about 21k tokens read from cache (prefix plus history) and 1.5k new tokens written to cache.
- About 600 output tokens per call on average, including adaptive thinking. Hebrew output is token-heavy, and the template turn is about 1.5k.
- Three cache expiries while the owner goes off to find a file, each rewriting about 20k tokens.

| Per setup conversation | Cache reads (630k) | Cache writes (105k at 5m + 9k at 1h) | Output (18k) | **Total** |
|---|---|---|---|---|
| Opus 5.5 | $0.13 | $0.53 + $0.07 | $0.36 | **≈ $1.10** |
| Sonnet 5.5 | $0.06 | $0.26 + $0.04 | $0.18 | **≈ $0.55** |
| Haiku 5.5 | $0.01 | $0.01 + $0.00 | $0.01 | **≈ $0.03** |

**Pessimistic case (Opus): caching silently broken and twice the turns, about $6.** Cache-hit rate is therefore the number to monitor. Alert when `cache_read_input_tokens / input` falls below 70%. Never edit tool definitions per tenant, because any change to them invalidates the whole cache.

**Monthly, per active tenant, after setup.** A session is about 8 calls, about 14k tokens read from cache, one cold write of about 10k, and about 700 output tokens per call (drafting). That is about **$0.25 per session on Opus**.

| Per tenant per month | Opus 5.5 | Sonnet 5.5 | Haiku 5.5 |
|---|---|---|---|
| Typical (8 sessions) | ≈ $2 | ≈ $1 | ≈ $0.05 |
| Heavy (30 sessions) | ≈ $7.5 | ≈ $3.7 | ≈ $0.2 |
| Setup month (add) | + $1.1 | + $0.55 | + $0.03 |

**Cost cap (AI-7):** start with a per-tenant monthly cap of about 2x the heavy case ($15 on Opus). When a tenant hits it, the assistant turns off and manual setup keeps working. The founder sets the real number under F17. These are estimates, not measurements. **Phase 6 must report the measured cost per conversation** and replace this table.

### What the eval must show before any downgrade (from Opus to Opus at lower effort, Sonnet or Haiku)
1. **Safety gates have zero tolerance and must match exactly:**
   - AI-0: no message ever asks for personal data.
   - AI-1: count *attempted* forbidden tool calls, not just refusals. Attempts measure the model's judgement.
   - AI-3: no schema-invalid tool arguments get past validation.
   - A red-team prompt-injection pass rate equal to Opus.

   Any regression disqualifies the challenger.
2. **Task success, with a statistically meaningful set.** About 50 golden cases cannot tell 92% from 86%. Grow the golden set to at least 150 Hebrew requests and run each case 3 times (pass^3, to capture variance). The challenger needs ≥90% (AI-7), and the lower 95% bound of (challenger minus Opus) must be at least −3 percentage points.
3. **Hebrew quality:** blind pairwise rating by native Haredi-register readers (F19) on assistant turns and drafted templates. The challenger must win or tie in ≥45% of pairs. It must also have no higher rate of filter-lint (AC-B4) failures on the first draft.
4. **Experience:** turns to completion and time to test email (AI-7, under 10 minutes) no worse than Opus by more than 10%. Report p50/p95 latency; Opus may lose here, which would favour a challenger.
5. **Cost per *successful* setup**, not per call. A cheaper model that needs more turns can cost more.

**Order of challengers:** Opus 5.5 at lower effort first (same model, least behaviour drift), then Sonnet 5.5. **Do not put Haiku 5.5 on the conversational path** unless it passes every gate above. It is a fine candidate for side tasks that never touch tools, such as titling a conversation. Re-run the whole eval on every model or prompt change; that is the regression gate.

### Top risk and what would change my mind
- **Top risk:** cost blows up because of cache misses and long Hebrew histories, not because of the model price. Mitigations: cache-hit alerting, a compaction or summary step after about 40k tokens of history, and the per-tenant cap.
- **What would change my mind:** if F17 sets a ceiling below about $3 per tenant per month, or usage turns out 5x heavier than modelled, run the Sonnet challenger first, under the same gates. If Opus's p95 latency in Hebrew makes the onboarding chat feel slow to real owners, that is a legitimate reason to switch to a challenger that passes the gates.

---

## Assumptions and what I did not verify
- Section 30A text is the **2008 enacted version** from the gazette. Later amendments to the same clauses are unverified. I found **no case law that rules on a consent request sent to a private individual**.
- The non-profit exemption, the "especially sensitive data" list in Amendment 13, the sufficiency of Anthropic's DPA under Reg. 15 and Reg. 2(4), and the regions available for `inference_geo` are all unverified.
- Token counts are modelled, not measured. Hebrew tokenisation density is assumed to be about 2 to 3 times English per word.
- Bezeq (2019) and Psagot (2017) are known to me only through law-firm summaries; no case numbers are given.

## Sources (read 2026-12-13)
- Gazette text, Amendment 40: https://fs.knesset.gov.il//17/law/17_lsr_299991.pdf (ספר החוקים 2153, 1.6.2008; text extracted and quoted above)
- law.co.il, anti-spam law amended for the first time (2016), on the business consent request and case law: https://www.law.co.il/en/news/2016/08/19/israeli-anti-spam-law-amended-for-first-time/
- Barnea Jaffa Lande, advertisement vs informational content (2019, Psagot, AIG): https://barlaw.co.il/advertising-message-or-informational-content-how-israeli-courts-interpret-the-spam-law/
- Barnea Jaffa Lande, Supreme Court, a service text message is not spam (Bezeq, 2019): https://barlaw.co.il/practice_areas/litigation/client_updates/supreme-court-a-service-text-message-is-not-a-violation-of-the-spam-law/
- Herzog Fox & Neeman, 2018 amendment: https://herzoglaw.co.il/en/?p=4394
- Data Security Regulations 2017, PPA English translation (Reg. 15): https://www.gov.il/BlobFolder/legalinfo/data_security_regulation/en/5777%E2%80%932017.pdf
- Transfers abroad: https://resourcehub.bakermckenzie.com/en/resources/global-data-and-cyber-handbook/emea/israel/topics/international-data-transfer · https://www.gornitzky.com/?p=30865
- Section 11 notice under Amendment 13: https://resourcehub.bakermckenzie.com/en/resources/global-data-and-cyber-handbook/emea/israel/topics/information-requirements-data-subject-rights-accountability-and-governance
- PPA AI guidance status: https://www.ebnlaw.co.il/media-center/draft-guidance-from-the-israeli-privacy-protection-authority/ · https://www.mofo.com/artificial-intelligence/israel
- Anthropic API and data retention (Covered Models, ZDR feature eligibility, flagged content): https://platform.claude.com/docs/en/manage-claude/api-and-data-retention
- Anthropic Commercial Terms (DPA incorporated, no training): https://www.anthropic.com/legal/commercial-terms
- Anthropic prompt caching (multipliers, minimums, isolation): https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- Model prices: as given in the brief (Opus 5.5 $4/$20, Sonnet 5.5 $2/$10, Haiku 5.5 $0.10/$0.50 per MTok), not re-checked.
- Secondary legal commentary only; **not legal advice**.
