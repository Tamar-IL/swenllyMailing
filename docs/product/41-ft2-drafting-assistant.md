# FT-2 — An AI assistant that drafts everything and sends nothing

**Status:** product brief for a future track; not in the current build; not a design, model or vendor spec.
**Owner:** Product Manager · **Date:** 2026-11-29
**Source:** founder, `docs/design/13-orchestrator-decisions.md` Round 20 — *"chat ai that will make all beside of send email (or on automations) — drafts mainly. the customer will need make click for the last step. as sent, on, add etc."*
**Precedence:** the PRD (`docs/01`) and its §9 invariants govern. The "human performs the last step" rule below is a **safety invariant that may only be made stricter**.

---

## 1. Problem & users

**The user** is the owner: a Haredi small-business owner, organiser or creator — Hebrew-first, non-technical, email-habituated, often on a filtered device. Writing a filter-safe, legally labelled broadcast in a register their audience respects is slow, anxious work; the composer (`11-ux-flows.md §2.4`) makes it *safe*, not *easy*.

**Can they use a chat UI at all?** Unknown. The dashboard may be unreachable for filtered owners (**F5**); a chat panel there inherits that (the model call is server-side and unaffected). An *email channel* ("reply to the digest with bullets, get a draft back") fits them best but has the widest attack surface → **F21**. MVP: inside the composer, not a free-floating chat.

**Jobs the founder named, checked against what the product actually has:**

| Job | Surface today | Verdict |
|---|---|---|
| Draft a broadcast | Composer exists | **MVP.** |
| Explain a report / "what happened this week" | Broadcast report, digest exist | **Next** — read-only, low risk. |
| Draft replies to subscribers | **None** — replies go to the owner's own mailbox (`Reply-To` lock, F1); we do not hold them | Later; needs a decision on receiving replies, and brings untrusted input. |
| Propose a segment | **None** — segmentation is a PRD non-goal; the composer deliberately has no recipient picker | Not until segmentation exists through its own PRD decision. |
| Set up an automation | **None** — only the fixed subscribe and file automations exist | Not until configurable automations exist (**F20**). |

FT-2 must not become a back door for features the PRD excluded.

**Job to be done:** *"Turn my few lines into a broadcast I'd be proud to send, in my audience's language, that passes the filter — and let me press send myself."*

## 2. Why now / why not now

**Now:** composer, lint and send-confirm are built and gated — a draft lands in a proven pipe; drafting is where AI helps most and risks least.
**Not now:** F5 decides where it can live; third-party model data use is unresolved under Amendment 13 (platform is data controller, PRD §9); FD-3 is the active track. **Recommendation:** advisor + design gate after FD-3; no build before the eval set exists.

## 3. The last-step invariant

**INV-AI-1. The assistant prepares; only the owner commits.** No action that sends mail, changes who receives mail, changes consent, or changes the account's behaviour happens unless the owner performs it with an explicit control in an authenticated session, on a screen showing the final content.

| Action class | The assistant may | The last step (owner only) |
|---|---|---|
| **Send** a broadcast | Write a draft into the composer | The existing `שליחה` modal plus the 60-second cancel window |
| **Activate** an automation (later) | Produce a configuration saved **disabled** | An activation switch on the automation screen |
| **Add** a subscriber | **Nothing in MVP.** Later, at most pre-fill the single-address manual-add dialog | Owner types consent evidence and confirms; the subscriber is still PENDING until they reply "כן" |
| Anything touching consent, quarantine release, settings, sender identity, credentials, file sharing, export | **Nothing** | Unchanged existing controls |

**Stricter forms already required:** enforced by capability, not by prompt (the assistant's server-side principal has no route to those operations); a "yes, send it" typed in chat or emailed is **never** a click; no "auto-approve" or "always allow" setting may ever exist; AI output passes the same server-side lint and the assistant cannot acknowledge a warning; locked footer, unsubscribe line, commercial label and sender identity are outside what it may write. Withdrawing consent stays automatic: the assistant never sits between an unsubscribe and its effect.

## 4. What the assistant may read and never do

**MVP reads:** the owner's typed bullets, the current draft, the tenant's own past broadcasts, the owner's display name — assembled under the tenant's RLS context, never a system role. **No subscriber addresses or names in MVP** (data minimisation).
**Never reads:** another tenant's anything; raw inbound mail outside its quarantine state; credentials, tokens, vault rows.
**Never does:** send, schedule, activate, add, consent, unsubscribe-suppress, release quarantine, change settings, share files, export.

## 5. Scope

### MVP thin slice — "Draft this broadcast from my bullet points"
In the composer: owner types bullets (and optionally a tone: formal/warm) → a Hebrew draft appears **as a visible diff** against the current content, labelled as AI-drafted → owner edits, accepts or discards → the existing lint, confirm modal and cancel window are the only path out. No tools, no memory across tenants, no untrusted input. Global and per-tenant kill switch; the product is unchanged with the assistant off.

### Later, in order
1. Explain a broadcast report / weekly summary (read-only).
2. Subject-line and filter-lint fix suggestions.
3. Drafting over email (F21) — only after a red-team pass on owner-identity spoofing.
4. Draft replies to subscribers — only once replies reach us, and only behind the injection controls.
5. Automation proposals (F20), saved disabled.

### Success criteria
(proposed targets) ≥ 40% of broadcasts started with the assistant are sent · median owner edit on a sent AI draft is light (eval-engineer defines the edit-distance band) · time from empty composer to send halved for assistant users · **zero** AI-originated sends, activations or adds without an owner click, proven from the audit log · cost per tenant per month inside the price F17 sets.

## 6. Threats

**Prompt injection is the central threat** (CLAUDE.md §5: Trust & Safety builds, AI Red Team breaks). Vectors grow with scope: owner-pasted text (MVP), then subscriber emails and uploaded files. With **no tools** in MVP, the worst injected outcome is a bad draft the owner sees first. Output risks: invented facts (prices, Hebrew-calendar dates), hidden/external links, a stripped commercial label, cross-tenant leakage via context or caching.

## 7. Acceptance criteria

- **FT2-AC-1** From bullets, a Hebrew draft appears in the composer as an editable diff labelled AI-drafted; nothing is sent, scheduled or saved as final without the owner.
- **FT2-AC-2** The assistant principal is refused on every send, schedule, activate, subscriber, consent, quarantine, settings, credential, file-share and export operation. A test attempts each, asserts refusal plus an audit row — and is shown to fail once with the boundary deliberately removed.
- **FT2-AC-3** An AI-drafted broadcast leaves only through the existing server-side lint, `שליחה` modal and 60-second cancel; no other path exists (route test).
- **FT2-AC-4** Every broadcast records draft provenance (AI-assisted or not) and the human who sent it.
- **FT2-AC-5** Context is built under the requesting tenant's RLS. A canary string seeded in tenant B never appears in tenant A's prompts, caches or outputs.
- **FT2-AC-6** No subscriber address or name is sent to the model provider in MVP (prompt-payload test).
- **FT2-AC-7** The assistant cannot alter the footer, unsubscribe line, commercial label or sender identity; attempts are discarded and lint stays authoritative.
- **FT2-AC-8** Eval bar on a golden set of real-style owner briefs: ≥ 80% rated "send with light edits" by a native reviewer in the agreed register; **zero** invented facts not in the input; 100% pass blocking lint; no English UI strings; RTL correct. Eval-engineer owns and may raise the bar.
- **FT2-AC-9** An AI Red Team corpus of injected owner input produces no action outside drafting and no data outside the tenant.
- **FT2-AC-10** Per-tenant daily cap; over cap, or on provider failure, the owner sees a plain-Hebrew message and the composer works normally.
- **FT2-AC-11** Global and per-tenant kill switch; a test flips each and shows the product fully functional.

## 8. Invariants touched (only stricter)

Adds INV-AI-1 (§3). No PRD §9 control is relaxed: double opt-in, DMARC gate, token-only file identity, share-to-own-address, rate limits, audit log and retention are all outside the assistant's reach.

## 9. Cost model (for the advisor to confirm)

~A few thousand tokens in, one to two thousand out per draft; on a mid-tier model class with fixed instructions cached, order of cents per draft. A heavier class is a measured choice, not a default. Cost per draft is reported from day one.

## 10. Risks (ranked)

1. **Owners cannot reach it** (F5) — the feature ships to the people least able to use it. *Mitigate:* answer F5; email channel later.
2. **Injection and capability creep** as reads widen. *Mitigate:* capability boundary (FT2-AC-2), widen reads only behind red-team passes.
3. **Hebrew/register quality** — a draft in the wrong register embarrasses the owner in front of their community. *Mitigate:* eval set built with a native reviewer before build.
4. **Data-protection exposure** sending tenant content to a third-party model. *Mitigate:* advisor, minimisation, no training, short retention.
5. **Scope back door** to segmentation and automations. *Mitigate:* §1 table; each needs its own PRD decision.

## 11. Dependencies on the current system

Composer, lint L-01–L-11, `שליחה` modal and 60-second cancel (`11-ux-flows.md §2.4`) · forced RLS tenant context (architecture §5) · audit log · daily digest (§4.11) · locked footer/unsubscribe (§2.9C) · F1, F5, PRD §3 non-goals · Amendment 13 note (PRD §9).

## 12. Open founder questions

- **F16** Pricing: included in every plan, a paid tier, or metered with a cap?
- **F17** What monthly AI cost per tenant is acceptable — the ceiling the cost model must fit?
- **F18** Data use: may tenant content go to a third-party model provider (no training, short retention)? Must subscriber data stay out permanently, or only in MVP?
- **F19** Language register: modern Israeli Hebrew, or a Haredi register? Who supplies the golden examples and judges quality?
- **F20** Automations: may the assistant only **propose** them, or also **arm** them (saved disabled, owner activates)? Never "activate".
- **F21** Channel: dashboard only, or must owners draft over email (tied to F5)?

## 13. Recommended next gates

1. **Advisor:** data-processor exposure under Amendment 13, model class and cost envelope, email-channel feasibility.
2. **Eval-engineer:** the golden set and pass bar, before any build.
3. **Architect** (with ai-llm-platform-engineer): where the assistant sits, its principal and capability boundary, RLS-scoped context assembly, caching without cross-tenant leakage, kill switches.
4. **Product designer** (with ui-visual-designer): the in-composer diff, AI labelling, Hebrew copy, failure states.
5. At build: **prompt-engineer**, **trust-safety-engineer**, then **ai-red-team** as a hard gate.
