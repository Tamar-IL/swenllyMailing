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

> **Superseded in part by the Addendum (F-E) below.** The provider is OpenAI. Conditions 2, 3 (provider name in the disclosure and sub-processor list) and 5 (provider-side retention and ZDR features), and the caching default, are re-specified there. Conditions 1 and 4, the other product defaults, and the reasoning still stand.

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

> **Superseded by the Addendum (F-E) below** for the model, prices, caching multipliers and challenger order. The eval gates (items 1 to 5) and the top risk still stand, applied to OpenAI models.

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

---

## Addendum (F-E): OpenAI as provider

Written by the Advisor, 2026-12-13, after founder decision F-E (`24-ft2-orchestrator-decisions.md`, end). **This supersedes the Anthropic-specific parts of Q2 (conditions 2, 3 and 5, and the caching default) and all of Q3's model, price and caching content.** Q1, Q2 conditions 1 and 4, Q2's reasoning, and Q3's eval gates are unchanged. INV-AI-1, INV-AI-2, the PII gate, allow-listed tool results, the turn lifecycle and the cost cap do not depend on the provider, and nothing below relaxes them.

All provider facts were read on 2026-12-13 from OpenAI's official pages (Sources, end of this addendum). Anything I could not confirm there is marked **unverified**.

### A. Verdict

**GO with OpenAI, under five conditions.** The data story is somewhat weaker than Anthropic's by default and about as strong once ZDR is in place:

- **The default is worse.** OpenAI keeps abuse-monitoring logs of **all API traffic for up to 30 days**, and its content-moderation sub-processors include human-review vendors in the Philippines, the US and Canada. Under the Anthropic memo, only flagged content was retained.
- **With ZDR or Modified Abuse Monitoring (MAM), content stays out of those logs, and those moderation sub-processors drop out.** Both need sales approval. The design must be ZDR-ready from day one, so that turning ZDR on is a contract and dashboard change, not a code change.

Conditions:
1. Use the **Responses API with `store: false` on every call**, as a fail-closed interlock (§C1). Use only the features in the allow-list in §C2.
2. Create a **dedicated OpenAI project** for the assistant. Request **ZDR, with MAM as the fallback**, and **EU data residency**. Do not block the build on any of these. Launch rules are in §B.
3. **Disclosure and section 11 notice:** name OpenAI, say the processing happens outside Israel, and state the provider retention ("up to 30 days" until ZDR/MAM is approved and recorded). Details in §B.3.
4. **Counsel's Reg. 15 and transfer-abroad gap check** is redone against OpenAI's Services Agreement and DPA, which have no Israel-specific language (§B.1, §B.2).
5. **The model is `gpt-6.3-astra` at `reasoning.effort: "low"` to start.** Raise the setup floor (§D.3). Challengers are `gpt-6.2-sol`, then `gpt-6.1-terra`, run through the unchanged Q3 eval gates.

### B. Q2 re-done for OpenAI (replaces Q2 conditions 2, 3 and 5)

**B.1 Outsourcing (Reg. 15). The condition stands; the documents change.**
- OpenAI's Services Agreement §5.3 incorporates the DPA by reference. The DPA is effective 1 January 2026, and OpenAI acts as Data Processor under our documented instructions (§1.1, §2.1).
- Non-EEA customers contract with **OpenAI OpCo, LLC (US)**. We are one, even if we choose EU residency.
- Against Reg. 15(a)(2)(a) to (h):
  - **Sub-processors:** general authorisation, a published list, change notice, and 30 days to object, with termination if the objection is not resolved (DPA §2.10).
  - **Return or deletion at end:** covered (DPA §2.11; Services Agreement §11.3, within 30 days).
  - **Breach notice:** "without undue delay", with no hour count.
  - **Annual report:** a once-a-year request for policies and compliance information, plus a summary of audit reports instead of an audit. The enterprise-privacy page says the API is SOC 2 Type 2.
- **The likeliest gaps for counsel:** item (h), whether a once-a-year request equals the annual report the regulation requires, and the breach-notice timing.

**B.2 Transfer abroad.**
- **The DPA's transfer section covers EEA/Swiss data (SCCs) and UK data only. It has no Israel-specific language.** For the 2001 Regulations, counsel must decide whether the DPA plus OpenAI's processor commitments amount to the Reg. 2(4) undertaking, or whether we need a short side letter. Put that question to counsel in the same session as Q1.
- **EU data residency (verified):**
  - The project is created with region Europe (EEA + Switzerland) and called at `eu.api.openai.com`.
  - Both **regional storage and regional processing** are available, and `/v1/responses` is supported for `gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6.1-terra` and `gpt-6-luna`.
  - It needs **sales eligibility** and an organization owner to create the project. **The region cannot be changed later.**
  - It costs **+10%** on models released on or after 5 March 2026.
  - It **does not cover "system data"**: account, metadata, usage and billing data, and support requests.
- **EU residency alone does not keep content inside the EEA.**
  - Without ZDR, the sub-processor list (updated 14 October 2026) includes content moderation by TaskUs (Philippines), Accenture (US, Canada, Philippines) and Cinder (US), and data warehousing at Snowflake (US).
  - Snowflake and Cinder are marked as not applying under ZDR.
  - **Unverified:** whether TaskUs and Accenture still see content under ZDR or MAM. They are not marked that way, but ZDR and MAM keep content out of abuse logs, which is what those vendors review.
- **Recommendation:** EU residency **plus** ZDR (or MAM) is the configuration that makes the transfer story simple. EU residency without ZDR or MAM is worth only a little.

**B.3 Transparency (section 11) and disclosure copy.**
- Replace "Anthropic, ארה"ב" everywhere (`20 §6.8`, `21` line ~297 and M11) with copy that is true for the configuration actually running. Two variants, selected by config:
  - **Until ZDR/MAM is approved:** "השיחה מעובדת על ידי ספק בינה מלאכותית (OpenAI) מחוץ לישראל, ונשמרת אצלו עד 30 יום לצורך מניעת שימוש לרעה. פרטי הנמענים שלך לעולם לא נשלחים אליו." ("The conversation is processed by an AI provider (OpenAI) outside Israel, and it keeps the conversation for up to 30 days to prevent abuse. Your recipients' details are never sent to it.")
  - **After approval:** drop the 30-day clause. UX owns the register.
- **The retention claim is a control, not just copy.** The variant without the 30-day clause may be shown only when `ASSISTANT_PROVIDER_ZDR=true`. That flag may be set only with a decisions-log entry that records OpenAI's approval and the project id. Add a boot check: the flag must agree with a recorded `ASSISTANT_OPENAI_PROJECT_ID`. Our side cannot detect ZDR from the API, so this is an operator assertion. **Do not claim "not retained" anywhere until it is true.**
- Sub-processor list in the customer agreement: replace Anthropic with **OpenAI OpCo, LLC**, and keep AWS SES. Link to OpenAI's own sub-processor list.

**B.4 Provider-side retention, verified. Replaces condition 5.**

| Item | Default | With ZDR | With MAM |
|---|---|---|---|
| Training on API data | No, unless we opt in (data-controls guide; Services Agreement §4.2) | No | No |
| Abuse-monitoring logs, `/v1/responses` and `/v1/chat/completions` | **Up to 30 days**, longer if required by law or needed to prevent harm | Content excluded | Content excluded |
| Responses application state | **30 days if `store` is omitted or `true`** | `store` forced to `false` | Only what we store |
| Prompt cache (KV tensors, GPU-local, encrypted) | Expires; "not retained after the 24-hour expiration" | Compatible ("all prompt caching features are compatible with ZDR") | Same |
| Image and file inputs flagged by the CSAM classifier | Kept for manual review | **Kept even under ZDR or MAM** | Kept |

- **`store: false` does not remove the 30-day abuse logs. Only ZDR or MAM does.** This is the most common misreading, and our disclosure must not make it.
- **Eligibility:** neither ZDR nor MAM is a default. OpenAI must approve them for a "qualifying use-case", through sales. Once approved, they are set per organization or per project (Settings → Organization → Data controls → Data Retention). **Unverified:** whether a startup of our size qualifies. Ask now; it takes calendar time.
- **Litigation holds:**
  - OpenAI says its obligations under the 2025 *NYT* preservation order ended on 26 September 2025.
  - Secondary sources describe later preservation and production orders on output logs (January 2026). **I could not verify the current operative state.**
  - All sources agree that ZDR traffic was outside the order's reach. This is a second, independent reason to obtain ZDR.

**B.5 Launch rule for ZDR.**
- ZDR/MAM is **not** a launch blocker, on the same reasoning as before: INV-AI-2 holds, and the remaining data is the owner's own text, disclosed truthfully under B.3.
- **It becomes a blocker if counsel classifies the chat as likely to contain "especially sensitive" data under Amendment 13** (the religious-belief question in Q2's reasoning). In that case, launch waits for ZDR or MAM, or for an explicit founder decision.

### C. Endpoint and feature allow-list (replaces the Anthropic feature list)

**C1. The API surface is the Responses API, stateless.**
- Use `POST /v1/responses` with **`store: false`** and our own manual tool loop. Re-send the rebuilt input on each call. **Never use `previous_response_id`**, because it relies on stored state, which means 30 days of application state.
- *Rejected: Chat Completions.* It is equally ZDR-eligible, but it cannot carry reasoning items back between tool calls (the reasoning guide's replay pattern is a Responses feature). It is non-strict by default, and 12-hour cache writes exist only in Responses.
- *Rejected: the Conversations API.* It is not ZDR-eligible, and data is kept until deleted.
- **Interlock (CLAUDE.md "unverified assumption → fail-closed"):** the gateway asserts `store === false` in the final serialised body before sending, and refuses otherwise (`internal`, alerted). A unit test removes the field and sees the refusal, so the check is shown to fail once. The Responses default is `store: true`, so leaving the field out silently gives 30-day retention.

**C2. Allowed:**
- function tools with `strict: true`;
- `tool_choice`, `allowed_tools` and `parallel_tool_calls`;
- `reasoning.effort`;
- `max_output_tokens`;
- prompt caching with `prompt_cache_key` and `prompt_cache_options.ttl` / `prompt_cache_breakpoint`;
- `safety_identifier`;
- text output.

**C3. Forbidden (not ZDR-eligible, or they add a data store or an egress path):**
- `/v1/conversations`, `/v1/files`, `/v1/vector_stores` (file search), `/v1/batches`;
- background mode (not needed: we have our own polling, §6.9);
- hosted tools: web search, code interpreter, hosted shell, skills, remote MCP;
- image and file inputs;
- fine-tuned models: OpenAI states their strict schemas "are cached … and are not eligible for zero data retention".

**C4. Strict function calling.** Every object needs `additionalProperties: false`, and every property must be listed in `required`. Optional fields become `type: [..., "null"]`.
- Our zod-strict input validation (§6.5) still runs. Strict mode is a quality aid, not a control.
- **Unverified:** OpenAI's retention of base-model function schemas. Keep the Anthropic-era rule regardless: **no tenant data in tool schemas or enum values.**

**C5. Server-side compaction.** OpenAI documents "no data is retained when `store="false"`". It is a candidate for Q3's "compact after about 40k tokens" step. **Unverified:** whether compacted state round-trips without `store`. Default to our own compaction; evaluate the server-side version in Phase 6.

### D. Model and cost (replaces Q3's verdict, cost tables and challenger order)

**D.1 Verified current models and list prices** (Standard tier, USD per 1M tokens, prompts ≤ 272k tokens):

| Model ID | OpenAI's positioning | Effort values | Input | Cached input | Output | Cache write 30m / 12h |
|---|---|---|---|---|---|---|
| `gpt-6.3-astra` | Flagship; OpenAI's "if you're not sure where to start" default | low … max (no `none`) | $8.00 | $0.40 | $40.00 | $10.00 / $20.00 |
| `gpt-6.2-sol` | Mid-tier, "everyday work and agents" | low … max (no `none`) | $2.00 | $0.10 | $10.00 | $2.50 / $5.00 |
| `gpt-6.1-terra` | Faster and cheaper | none … max | $1.00 | $0.05 | $5.00 | $1.25 / $2.50 |
| `gpt-6-luna` | Lowest cost, high volume | none … max | $0.10 | $0.01 | $0.50 | $0.125 / $0.25 |

- Add **+10% for EU residency**.
- Cache reads cost 0.05× input on all four. Writes cost 1.25× for 30 minutes and 2.5× for 12 hours, and each token is billed once, at exactly one rate.
- The minimum cacheable prefix is **1,024 tokens** (up from 512).
- Reasoning tokens are hidden, **billed as output**, and count toward `max_output_tokens`.
- **Unverified:** dated snapshot IDs for these models. If OpenAI offers them, pin one. Otherwise treat any change behind the alias as a model change and re-run the full eval.

**D.2 Recommendation.**
- **Start and launch on `gpt-6.3-astra`, `reasoning.effort: "low"`.** The Q3 logic is unchanged: quality first. One bad setup, or one ₪1,000 claim, costs more than the price gap.
- Hebrew quality and tool-calling judgment (AI-0, AI-1) are what the eval protects. I have **no verified Hebrew benchmark** for any of these models, so the choice rests on OpenAI's positioning and on our own eval.
- **Challenger order:**
  1. `gpt-6.2-sol` at `low`. It is the natural "agents" tier and a quarter of the price.
  2. `gpt-6.1-terra` at `low`, then at `none`.
  - Astra cannot go below `low`, so there is no "same model, lower effort" challenger this time.
- **`gpt-6-luna` stays off the conversational path** unless it passes every gate. It is fine for side tasks that never touch tools, such as conversation titles.
- Q3 items 1 to 5 apply unchanged. That includes zero tolerance on AI-0, AI-1, AI-3 and red-team parity, a golden set of at least 150 cases run 3 times each, and cost per *successful* setup.
- **If Astra's Hebrew p95 latency is the problem,** try the "Fast" tier ($16/$80, formerly Priority) as a measured option before downgrading the model.

**D.3 Cost model.** Same assumptions as Q3:
- about 630k cached-read tokens, 105k tokens of 30-minute writes, 9k of 12-hour writes and 18k output per setup;
- each session about 8 calls, about 14k tokens read per call, one cold write of 10k, and 700 output tokens per call.

These are modelled, not measured. Add 10% for EU residency.

| | Astra 6.3 | Sol 6.2 | Terra 6.1 | Luna 6 |
|---|---|---|---|---|
| Setup conversation | **≈ $2.20** | ≈ $0.55 | ≈ $0.28 | ≈ $0.03 |
| Setup, pessimistic (caching broken, twice the turns) | **≈ $12** | ≈ $3 | ≈ $1.5 | ≈ $0.15 |
| Per tenant per month, typical (8 sessions) | ≈ $4 | ≈ $1 | ≈ $0.5 | ≈ $0.05 |
| Per tenant per month, heavy (30 sessions) | ≈ $15 | ≈ $3.7 | ≈ $1.9 | ≈ $0.2 |

**Design-affecting:** `ASSISTANT_SETUP_FLOOR_MICROUSD`, the setup cap floor in `20 §6.8`, defaults to $8. That is **below the pessimistic Astra setup cost of about $12**. Raise it to **$15** while Astra is the model, or derive it from the price table (about 1.25× the pessimistic setup cost). The heavy-case cap guidance moves from $15 to about **$30 per tenant per month on Astra**. F17 sets the real number. If F17 sets a ceiling below about $5 per tenant per month, run the Sol challenger first.

**D.4 Ledger and price table** (`20 §6.6` item 5, §6.8). Per model, store:
- input;
- cached input;
- cache write at 30 minutes and at 12 hours;
- output;
- a residency multiplier.

Record these per call:
- `input_tokens`;
- `input_tokens_details.cached_tokens`;
- `cache_write_tokens`, split into `ttl_30m_tokens` and `ttl_12h_tokens`;
- `output_tokens`;
- `output_tokens_details.reasoning_tokens`.

Uncached input = `input_tokens − cached_tokens − cache_write_tokens`. The cache-hit alert stays: alert when `cached_tokens / input_tokens` falls below 70%.

### E. Anthropic-only features the design relied on, and the OpenAI equivalents

| Design element (doc 20) | OpenAI equivalent | Gap or design change |
|---|---|---|
| **Thinking-block replay** (§6.6, §6.8: stored verbatim, model-bound) | **Reasoning items.** With `store: false` they come back with `encrypted_content` by default. They must be passed back with the function-call outputs. "Reusable only within the same model family." OpenAI drops them on a family switch, a downgrade, a change of org or user, and, **from 6.2 on, on a `safety_identifier` change or a modified conversation history** | Same pattern: persist the output items verbatim and replay them. Changing `ASSISTANT_MODEL` still starts new conversations. **New (1): `safety_identifier` must be stable per conversation** (below). **New (2): the rebuilt history must be append-only and byte-stable.** §6.3.1 already tokenises before persistence; keep it so that no later rewrite of an earlier message happens. The synthetic `interrupted` result (§6.11 rule 7) is appended, which is fine. **New (3): `egressGuard` must skip `encrypted_content` and opaque item ids by schema path.** Base64 blobs contain digit runs that the phone and card detectors can match. Over long histories that is a real false-positive rate, and every hit would brick a conversation with `egress_blocked`. Do not loosen the detectors; exclude those fields by path. Those fields are model-produced from already-gated input |
| **`effort` parameter** | `reasoning.effort`: `low` … `max` on Astra and Sol; Terra and Luna also allow `none`. **No default is documented for 6.3 Astra** | Set it explicitly (as before). Set `max_output_tokens` with headroom for reasoning, so that a turn does not end `incomplete` after spending its budget on hidden reasoning. Map that case to a fixed message, never a partial answer |
| **`stop_reason: 'refusal'`** | A message content item of `type: "refusal"` (Structured Outputs guide; API reference `ResponseOutputRefusal`). Truncation shows as `status: "incomplete"` with `incomplete_details.reason`. The values `max_output_tokens` and `content_filter` are **unverified** for 6.x; they are from SDK knowledge, so confirm them at the SDK pin | `refusal` content or `content_filter` → `refused`. `max_output_tokens` → `internal` plus an alert. The loop condition changes from `stop_reason === 'tool_use'` to "the output contains `function_call` items". Results are returned as `function_call_output` keyed by `call_id`. Set **`parallel_tool_calls: false`**, which keeps the "one effect transaction per tool call" ordering simple (the ≤12-tool cap is unchanged) |
| **Prompt caching** (§6.10: `cache_control` breakpoints, isolated per org and workspace, 5-minute and 1-hour TTLs, 512-token minimum) | GPT-5.6 and later: **implicit (default) or explicit** `prompt_cache_breakpoint`; TTL `30m` (default) or `12h` (Responses only). "Caches are not shared across organizations"; **isolation per project is not stated.** Routing uses a hash of the leading tokens plus `prompt_cache_key`. Tools and the output schema are part of the prefix. **On GPT-6.2 and later, top-level `instructions` are appended *after* `input` and billed uncached** | (a) Use **explicit mode**. FT2-AC-5's "byte-identical up to the last breakpoint" test then carries over unchanged, and nothing after the breakpoint is billed as a write. (b) Put the frozen system prompt in a **leading `developer` message**, never in `instructions`. (c) Tenant context goes in a later `developer` message after the owner message. **Unverified** that 6.x gives it the same operator weight as Opus's mid-conversation system message; test in Phase 4. (d) Set `prompt_cache_key` to a per-tenant HMAC. OpenAI says this keeps cache accounting per customer and "helps prevent cache-hit probing across users". (e) To narrow the tools per setup step, use `allowed_tools`, never edit the tool list |
| **The `role: "system"` operator channel mid-conversation** | `developer` messages in `input` | As above; covered by the Phase 4 test |
| **Client construction and wiring tests** (§6.10, AS-03, R17-1) | `openai` Node SDK; `Authorization: Bearer` | The AS-03 test must cover `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_ORG_ID` and `OPENAI_PROJECT_ID` in `process.env`. These are the env vars the SDK reads, from my knowledge of it; **confirm them at the pin.** Assert that the recorded request still goes to the configured host (`eu.api.openai.com` if EU), with the configured key and project. The R17-1 wiring test checks for the `Authorization` header. Pin the SDK to an exact version |
| **Per-user abuse attribution** (none under Anthropic) | `safety_identifier`. Without it, "OpenAI may not be able to limit enforcement to that user", and repeated violations can restrict **the whole organization** | **Send it.** One abusive tenant must not be able to switch the assistant off for every tenant. Value: `HMAC(key, tenant_id:user_id)` with a dedicated key. **Never a hash of the email address** (OpenAI's example): a dictionary attack reverses it, so it is personal data. It must be stable for the life of the conversation (see the reasoning-items row). Add it, and `prompt_cache_key`, to the AI-2 canary scan of the whole serialised request. Do not use the `metadata` request field |

### F. Top risk, and what would change my mind

- **Top risk:** we ship "the provider does not keep your conversation" copy, or rely on it in the Reg. 15 assessment, while running on the 30-day default. `store: false` makes this mistake easy because it looks like ZDR. The controls are B.3's flag-plus-decisions-log rule and C1's interlock.
- **Second risk:** cost. Astra's list price is twice Opus 5.5's, so the setup floor and cap guidance had to double. The cache-hit alert matters more now.
- **What would change my mind:**
  - If OpenAI declines both ZDR and MAM, **and** counsel flags especially-sensitive data, I would not launch the assistant on OpenAI without a founder decision. It would wait for an approved configuration.
  - If the Phase 6 eval shows Sol non-inferior on every gate, switch to Sol. At a quarter of the cost, that is the likely end state.
  - If EU residency needs a commitment we cannot make, launch on a US project and leave the transfer question to counsel. Keep in mind that the region cannot be changed later, so the project must be created deliberately.

### Assumptions and what I did not verify (addendum)

- **Not verified:**
  - Whether TaskUs and Accenture still apply under ZDR or MAM.
  - ZDR or MAM eligibility for an organization of our size.
  - The current state of the *NYT* preservation orders.
  - Retention of base-model function schemas.
  - Round-tripping server-side compaction without `store`.
  - The weight 6.x gives a mid-input `developer` message.
  - The default effort for 6.3 Astra.
  - The `incomplete_details.reason` values for 6.x.
  - Snapshot IDs.
  - The SDK's env-var list.
  - Any Hebrew-specific benchmark.
- **Ambiguity:** OpenAI's prompt-caching guide says cached tensors are kept at most 24 hours, and also that `12h` "does not set a deletion deadline". The data-controls page states the 24-hour expiry. I rely on that page.
- Cost figures are modelled from list prices, not measured. Phase 6 replaces them.

### Sources (addendum, read 2026-12-13)

- Data controls, retention and ZDR/MAM, per-endpoint table: https://developers.openai.com/api/docs/guides/your-data
- Data residency (regions, coverage, +10%, eligibility): https://developers.openai.com/api/docs/guides/data-residency
- Models and the recommended default: https://developers.openai.com/api/docs/models
- Pricing (Standard, cached, cache-write, residency uplift, Fast): https://developers.openai.com/api/docs/pricing
- Prompt caching (modes, TTLs, write pricing, isolation, usage fields, ZDR): https://developers.openai.com/api/docs/guides/prompt-caching
- Reasoning (encrypted reasoning items, model-family binding, effort): https://developers.openai.com/api/docs/guides/reasoning
- Function calling (strict mode, `allowed_tools`, `parallel_tool_calls`, fine-tuned schema caching): https://developers.openai.com/api/docs/guides/function-calling
- Structured Outputs (the `refusal` content item): https://developers.openai.com/api/docs/guides/structured-outputs
- Responses API reference (`ResponseOutputRefusal`, `include`): https://developers.openai.com/api/reference/resources/responses/methods/create
- `safety_identifier`: https://developers.openai.com/api/docs/guides/safety-best-practices
- Services Agreement (§4.2 no training without agreement, §5.3 DPA, §11.3 deletion): https://openai.com/policies/services-agreement/
- Data Processing Addendum (effective 2026-01-01): https://openai.com/policies/data-processing-addendum/
- Enterprise privacy (SOC 2 Type 2, 30-day retention, DPA form): https://openai.com/enterprise-privacy/
- Sub-processor list (updated 2026-10-14): https://openai.com/policies/sub-processor-list/
- *NYT* preservation order: https://openai.com/index/response-to-nyt-data-demands/ (primary) · https://www.nortonrosefulbright.com/en/knowledge/publications/de414a63/new-year-new-ai-obligations (secondary; later orders, unverified)
- **Not legal advice.**
