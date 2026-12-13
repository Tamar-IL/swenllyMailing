# Research — In-App AI Assistant ("the assistant that does everything for me")

**Phase:** Discovery for a new feature · **Date:** 2026-12-13 · **Feeds:** `docs/product/42-ft2-assistant-v2-prd.md`

**The ask (founder):** an assistant inside Swenlly that does the work for the owner: it asks
for subscribers, then groups, then email templates, and does everything except the "big
things". It may send **test** emails. It may **not** send real emails, turn automations on,
or delete things.

---

## 1. What the market leaders ship (Dec 2026)

| Product | What the AI does | How it handles risky actions |
|---|---|---|
| **Klaviyo, Marketing Agent / Composer** | Turns a plain-language brief into campaigns, flows, segments and copy. Also reads performance data and audits campaigns. | It prepares drafts for review. Klaviyo says *"nothing goes live without human approval"*: a draft is never sent or scheduled, and new segments stay as previews until a campaign draft uses them. |
| **Mailchimp, Intuit Assist + Analytics AI** | Writes and rewrites copy in the editor. A conversational analytics agent arrived in May 2026. Building a whole campaign is still on the roadmap. | It works inside screens the user already uses, and the user always presses send. |
| **ActiveCampaign, Active Intelligence** | One conversational layer for the whole platform: campaigns, automations, insights, suggested segments. It keeps context across the workflow. | Human approval inside each workflow. |
| **Brevo, Aura** | Separate agents for each task: Marketing, Sales, Conversations, Data. Content, subject lines and segments. | It suggests, and the user applies. |
| **HubSpot, Breeze agents** | A prospecting agent writes outreach. | "Review before sending" vs "Send automatically" is a setting. The fully automatic mode exists and is the risky one. |

**Takeaways.**
1. The bar is **one conversational layer across the whole product** (ActiveCampaign) that
   **builds real objects** (Klaviyo). Writing help alone (Mailchimp) is not enough.
2. Every leader keeps the **real send** with the human. The founder's rule matches the
   industry's best practice.
3. Nobody in our market (Hebrew, RTL, filter-aware, inside the ₪1,000/message spam law) has
   this. It can be a real differentiator for a non-technical Haredi owner, who gains the most
   from "just tell it what you want".

## 2. Agent-safety research (what makes it *trustworthy*)

- **OWASP LLM Top 10 (2026): Excessive Agency (LLM03) and Prompt Injection (LLM01).** The
  root cause is too many functions, too many permissions or too much autonomy. Cleaning the
  input is **not** a root fix. The fix is **fewer tools**. If the agent is hijacked, the
  attacker gets everything the agent can do.
  → **Design rule: the "big things" are not tools.** The agent has no send-broadcast,
  activate-automation or delete tool, so neither a hijack nor a model mistake can do them.
  This is safer than a prompt rule or a chat "yes".
- **Treat all outside data as untrusted** (OWASP AI Agent Security Cheat Sheet). Our agent
  reads subscriber names, pasted CSVs and inbound email text, which is exactly the attack
  surface. Tool results go in as *data*, inside clear boundaries, and are never instructions.
- **Rank actions by risk; anything unknown gets the strictest treatment; don't ask about
  everything** (AWS Agentic-AI Lens; n8n; Letta). Asking for approval on every step trains
  people to click "approve" without reading. Reads run silently. Reversible writes run with a
  log and **Undo**. Anything that can't be undone or goes outside the account stays human-only.
- **An approval screen must show what will happen** (what changes, how many people, can it be
  undone). Otherwise "human in the loop" is only for show.
- **Anthropic, *Building effective agents* / *Writing tools for agents*:** keep the loop
  simple, and spend effort on **tool design** (clear names, clear boundaries, tool
  descriptions written like a good docstring) and on **evals**, more than on the prompt.

## 3. UX research: chat vs forms

- Vendor data (directional, not independently checked) reports that conversational setup
  lifts activation and cuts time to first value.
- The counter-view (UX Planet): **when the fields are known in advance, a form beats chat.**
  Chat that asks for one field at a time is slower.
- **What works best is a hybrid:** the chat leads, and its results appear as **structured
  cards and a live preview** (a contact table, a group, a template preview) that the user
  can edit directly. Notion and Miro pair a checklist with an agent.
  → We use a **guided setup checklist** (Subscribers → Groups → Template → Test email) with
  the assistant beside it, and the assistant remains available everywhere afterwards.

## 4. Model and platform

> **Superseded (founder decision F-E, 2026-12-13): the provider is OpenAI, not Anthropic.** The
> product runs on the OpenAI Responses API, stateless (`store: false`), with our own tool loop;
> the starting model is `gpt-6.3-astra` at `reasoning.effort: "low"`. The binding specification
> is `docs/design/22-advisor-ft2.md` "Addendum (F-E): OpenAI as provider" and
> `docs/design/20-ft2-architecture.md` §6. The text below is kept as the Discovery record. Its
> reasoning still holds (host the loop ourselves; `strict: true` tool schemas; the tenant ID
> comes from the server session, never from the model; measure cost per conversation before
> choosing a cheaper model); its provider, API and price are history.

- Build on **Claude** through the Messages API. We host the loop ourselves, because the
  Messages API is the documented route when you need custom approval, logging and
  conditional execution, and because every tool touches our own tenant-scoped database.
  Default model: `claude-opus-5-5` (strong Hebrew and tool use, $4/$20 per million tokens).
  Measure cost per conversation in the evals before deciding whether a cheaper model can
  handle some routes.
- Tool inputs use `strict: true` schemas. The tenant ID comes from the server session,
  **never** from the model's input.

## 5. Constraints carried over from System 1 (stricter only)

- **Consent:** a contact the assistant adds is **never** sendable. It enters as PENDING and
  goes through double opt-in (`docs/01` AC-S1..S4). A bulk paste is still a set of PENDING
  rows.
- **Filter safety:** every template the assistant writes passes the AC-B4 filter-safety
  check (no raw external links, image-light).
- **Tenant isolation:** AC-B1/AC-D2 apply to every tool.

## 6. What the other branches already contain (checked 2026-12-13)

| Branch | State |
|---|---|
| `main` | Docs only (the base of this branch). |
| `claude/swenlly-system-1-build-p27xzp` | **The main build**, last commit 2026-11-29. Node 22/TS API, Postgres with forced RLS, React/Vite web app, 56 migrations, about 1,800 tests. Has subscribe/consent, composer + filter lint + send modal + 60-second cancel, files, digest, Brevo/SES/Mailgun. **Already contains the FT-2 brief `docs/product/41-ft2-drafting-assistant.md`** (INV-AI-1, FT2-AC-1..11, founder questions F16–F21, still open). |
| `claude/cool-maxwell-jk8iw3` / `peaceful-fermat-oaj3iy` | An older cut of the build, plus subscription billing (`docs/06-prd-subscription-billing.md`), a dev container and a production deploy. It is **10 commits not in the build branch, and 94 behind it**. The two have diverged. |

Decisions in the build branch that the founder's new request runs into (`docs/design/11-ux-flows.md §7`):
- **No bulk CSV import.** It is "the single fastest route to ₪1,000-per-message liability". Revisiting it requires a per-address consent-evidence column and a signed attestation.
- **No segments or tags.** This is a PRD non-goal.
- **No templates or drag-and-drop editor.** Image and button templates are "actively harmful" under the filters.
- Only the fixed subscribe and file automations exist. There are no configurable automations.

So v2 of the PRD keeps INV-AI-1 and widens only what the assistant prepares. The new product
features it needs (capped batch add, groups, text-only templates, a self-test of a draft) are
listed as explicit founder decisions, not slipped in through the AI.

## Sources
- Klaviyo: [AI marketing agent for campaigns](https://www.klaviyo.com/composer/ai-marketing-agent-for-campaigns) · [Marketing agent](https://klaviyo.com/solutions/ai/marketing-agent) · [Introducing K:AI Marketing Agent](https://klaviyo.com/blog/introducing-kai-marketing-agent)
- Mailchimp: [Introducing Intuit Assist](https://www.mailchimp.com/newsroom/introducing-intuit-assist) · [Analytics AI launch (Intuit IR, 2026-05-28)](https://investors.intuit.com/_assets/_6a9ee074199c0a511699c988d19108db/intuit/news/2026-05-28_Intuit_Mailchimp_Launches_Analytics_AI_and_1313.pdf) · [AI tools](https://mailchimp.com/features/ai-tools/)
- ActiveCampaign / Brevo: [Active Intelligence overview](https://help.activecampaign.com/hc/en-us/articles/20843404001436) · [Brevo Aura](https://help.brevo.com/hc/en-us/articles/25951005963666) · [AC vs Brevo AI comparison (vendor-biased)](https://www.activecampaign.com/blog/ai-marketing-comparison-activecampaign-vs-brevo)
- HubSpot: [Prospecting agent, review before sending](https://knowledge.hubspot.com/prospecting/use-the-prospecting-agent?level=0)
- Safety: [OWASP LLM03:2026 Excessive Agency](https://genai.owasp.org/llm2026/llm032026-excessive-agency/) · [OWASP AI Agent Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/AI_Agent_Security_Cheat_Sheet.html) · [AWS Agentic AI Lens, HITL](https://docs.aws.amazon.com/wellarchitected/latest/agentic-ai-lens/agentsec04-bp02.html) · [n8n, HITL for tools](https://docs.n8n.io/build/integrate-ai/ai-examples/human-in-the-loop-for-tools) · [CIO, 5 things never without second approval](https://www.cio.com/article/4227762/5-things-i-would-never-let-an-ai-agent-do-without-a-second-approval.html)
- Agent design: [Anthropic, Building effective agents](https://www.anthropic.com/engineering/building-effective-agents) · [Anthropic, Writing tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents)
- UX: [UX Planet, if it's a form it should stay a form](https://uxplanet.org/ai-chat-or-not-if-its-a-form-it-should-stay-a-form-0294c59332d6) · [Perspective AI, state of AI onboarding 2026 (vendor)](https://getperspective.ai/blog/state-of-ai-onboarding-2026-saas-conversion-41-percent-activation-lift) · [ProductLed, AI onboarding](https://productled.com/blog/ai-onboarding)
