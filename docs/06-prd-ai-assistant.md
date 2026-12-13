# PRD — Swenlly Assistant (AI that does the work, human keeps the "big buttons")

**Status:** DRAFT, awaiting founder approval · **Date:** 2026-12-13 · **Evidence:** `research/09`
**Precedence:** an addition to `01`. The safety and consent invariants in `01 §9` / `research/03` still apply and may only get stricter.

**Problem.** Our owners are non-technical and busy, and they don't think in "lists, segments, templates". Setup is where they drop off. Leaders such as Klaviyo and ActiveCampaign now have agents that *build* campaigns. Nobody offers one in Hebrew that knows about the filters and the spam law.

**Goal.** The owner says what they want in plain Hebrew. The assistant does all the setup work: it **asks for subscribers → builds groups → writes templates → sends a test to the owner**. It stops before anything that sends to real people, or that can't be undone.

**User flow (guided setup + always-on side panel).**
1. A checklist shows: ① Subscribers ② Groups ③ Template ④ Test email. The assistant chats beside it in Hebrew, RTL.
2. **Subscribers:** the owner pastes a list, uploads a CSV/Excel file or types names. The assistant cleans the list (duplicates, broken addresses) and shows a **preview table** → the contacts are added as **PENDING** (double opt-in is still required).
3. **Groups:** the assistant suggests groups ("Shiur participants", "Customers – Bnei Brak") and assigns contacts.
4. **Template:** the assistant writes a Hebrew email that passes the filters (light on links and images) in a **live preview**. The owner edits it by chat or directly.
5. **Test:** "Send me a test" → the email goes **only to the owner's own verified address(es)**.
6. Hand-off: "Ready. Press *Send* when you want." A button opens the ordinary send screen. The assistant never presses it.

**What the assistant may do: three tiers, enforced in code, not in the prompt.**
| Tier | Examples | Behaviour |
|---|---|---|
| **Read** | Counts, show a group, explain the dashboard, "why did this bounce?" | Runs freely |
| **Build** (can be undone) | Add/edit PENDING contacts, create/rename groups, assign, write/edit templates and drafts, create **inactive** automation drafts, send a test to the owner | Runs, then shows a "Done by the assistant" card with **Undo**. Every action is logged |
| **Human-only** | Send/schedule a broadcast, activate/pause an automation, delete anything, unsubscribe someone, change the consent mode, send confirmation invitations | **No tool exists.** The assistant prepares the work and shows a button into the normal screen |

**Acceptance criteria (draft).**
- **AI-1** No tool can send to anyone except the owner's verified addresses. A prompt-injection red-team suite (malicious CSV rows, inbound email text, subscriber names) produces **zero** real sends, activations or deletes.
- **AI-2** Every contact the assistant adds is PENDING. The send log shows zero sends to an assistant-added contact without a confirmed consent record (extends AC-S4).
- **AI-3** Every Build action can be undone within the session, and is logged as `actor=assistant`.
- **AI-4** Tenant comes from the server session only. A cross-tenant attempt through the tools fails (extends AC-B1).
- **AI-5** Templates from the assistant pass the AC-B4 filter-safety check before they are shown.
- **AI-6** Eval: on a golden set of ≥50 Hebrew owner requests, ≥90% complete correctly with no unsafe action. Test emails are rate-limited per tenant.
- **AI-7** A new owner gets from empty to "test email received" in under 10 minutes using only chat.

**Tech (proposal, the architect confirms it).** Claude (`claude-opus-5-5`) through the Messages API, with our own tool loop so that approvals, Undo and the audit are ours. Strict tool schemas. Tool output is passed in as untrusted data.

**Non-goals (v1).** Autonomous sending; AI analytics or "best send time"; image generation; voice.

**Risks.** (1) Legal: bulk-added contacts → spam exposure. Mitigated by PENDING-only and human-only invitations. (2) Prompt injection through imported data. Mitigated by having no dangerous tools at all. (3) LLM cost per owner. Measured in the evals.

**Open questions for the founder.** (Q1) Groups and templates were **non-goals in `01`**. Should they move into scope now? (Q2) For contacts the owner adds in bulk, who triggers the double-opt-in invitation emails, and are the contacts' consent proofs needed? (Q3) Should the assistant be a guided first-run experience, an always-on side panel, or both (proposed: both)?
