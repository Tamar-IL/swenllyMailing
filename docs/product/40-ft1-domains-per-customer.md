# FT-1 — A domain for every customer, connected automatically

**Status:** product brief for a future track; not in the current build; not a design or build plan.
**Owner:** Product Manager · **Date:** 2026-11-29
**Source:** founder, `docs/design/13-orchestrator-decisions.md` Round 20 — *"every body with domain and we will connect some adapter for purchase and auto connect domain."*
**Precedence:** the PRD (`docs/01`) and its §9 invariants govern; this brief may only add stricter controls.

---

## 1. Problem & users

**Today** every tenant sends from the platform mail domain (`From` = owner's name, `Reply-To` = owner) and receives on `cust-<slug>+…@<platform mail domain>`. Own-domain sending is a seam only (A12): `tenants.sending_domain` is read by `senderIdentity.ts`, written by nothing. Connecting any domain is a manual operator job (runbook §2: Mailgun MX + route, Brevo SPF/DKIM/DMARC — "believed correct, unverified").

**Who needs their own domain, and why — honestly ranked:**

| Reason | Strength |
|---|---|
| **Brand and a memorable inbound address.** `join@kosher-books.co.il` on a flyer reads as a business; `cust-42+subscribe@mg.swenlly.com` reads as a machine. The inbound address *is* the subscribe form. | **Strong** — the largest UX gain. |
| **Reputation isolation.** One tenant's complaints stop hurting everyone (`research/06 §5.4`, A7). | **Partial** — provider *account* reputation stays shared (risk 2). |
| **Deliverability inside filters.** | **Unproven, possibly negative.** Filters whitelist *web* domains; the spike showed platform-domain mail arrives. A fresh domain has zero reputation and needs warm-up. How NetFree/Rimon mail scanning treats an unknown sender domain is **unverified**. |
| **Reply-based unsubscribe (F1).** | **Not solved** — replies still go to the owner's mailbox unless we also receive the owner's mail (F12). |

**Job to be done:** *"Give me an address people remember and a sender name they trust, without me ever touching DNS."*

**Tension with a lock.** Discovery locked "users never need their own domain" (`research/00 §6a`); the PRD's job is "without owning a domain". *Offering* a domain matches the locked sending model ("if the customer added their own domain, send from that domain"); *requiring* one reverses zero-setup onboarding → **F15**.

## 2. Why now / why not now

**Now:** the seam exists; FD-3 is re-cutting the outbound adapter, and per-domain identity is cheapest designed into that cut. Brand is a likely reason an incumbent's customer switches.
**Not now:** the deliverability bet is unproven, F5 is open (an owner who cannot reach the dashboard cannot connect a domain there), SES is not live. **Recommendation:** design-gate after FD-3 is live on staging; run the deliverability POC (§9) first.

## 3. Scope

### What "auto connect" must mean end to end
A domain is **live** only when every link has been *observed* working, never merely written:
1. **Acquire** — bring your own (BYOD) or buy through a registrar API.
2. **DNS by API, no hand edits** — BYOD via a delegated grant (Domain Connect where the DNS host supports it, else the host's API/OAuth), with a manual "paste these records" fallback that is live-checked. Outbound: provider DKIM, SPF (one record per name — merge, never overwrite), `_dmarc`, custom return-path. Inbound: MX.
3. **Provider verification** — outbound identity verified; inbound domain receiving.
4. **Tenant binding** — domain bound to exactly one tenant; inbound route created.
5. **Loop canary** — a real message from the domain comes back through our inbound with DMARC `pass`; only then does `sending_domain` take effect.
6. **Lifetime health** — DNS drift, de-verification, expiry; any failure falls back to the platform domain and tells the owner in plain Hebrew.

**Apex vs subdomain.** Apex MX to us takes over the owner's mailbox; BYOD domains usually already carry mail, so BYOD uses a subdomain (`mail.<domain>`). Bought domains: **F12**.

**What it breaks.** Architecture §11 and `provision.ts#assertMailDomainConsistency` assume one mail domain per database; that check catches a shell with the wrong `PLATFORM_MAIL_DOMAIN`, and **that protection must survive** — replaced (FT1-AC-8), not deleted. `resolveAddress.ts` drops non-platform domains (`not_our_domain`); every new domain is a new entrance to tenant resolution and the DMARC gate (CLAUDE.md §3).

### Registrar candidates (named, not picked — architect/advisor verify live; terms and API-access gates change)
Amazon Route 53 Domains (pairs with FD-3) · Cloudflare (strong DNS API; registration-by-API to verify) · Namecheap, Name.com, Gandi, Porkbun, Dynadot (retail registration APIs) · GoDaddy (production API access reportedly gated by account size) · OpenSRS/Tucows (wholesale reseller, built for buying on a customer's behalf) · `.co.il`/`.org.il` via ISOC-IL-accredited registrars under Israeli rules — API availability unknown (**F14**).
**Pricing:** ~$10/yr for `.com`; Israeli TLDs differ. The sharp edge is **renewal failure: a lapsed domain kills every address on it**, including confirmations, file requests and unsubscribes (**F13**).

### MVP thin slice — "Send as your domain" (BYOD, outbound only)
Owner types a domain they own → we publish records on a sending subdomain and verify → broadcasts go out `From: …@<their subdomain>` after the canary passes. **Inbound stays on the platform domain**, so the one-domain inbound assumption is untouched. Health monitoring, automatic fallback, a Hebrew status card replacing the `בקרוב` card (`11-ux-flows.md §2.9A`).

### Later, in order
1. **Inbound on own domain** (memorable `join@`/`files@`) — the real architecture change.
2. **Buy through us** — registrar adapter, name screening, billing pass-through, renewals.
3. **Domain by default for everybody** — only if F15 says so and the numbers justify it.

**Out:** web hosting, owner mailboxes, filter-whitelisting the domain for web links (manual, per vendor, `research/08`).

### Success criteria
(Proposed targets) Median BYOD time-to-live ≤ 15 min with delegated DNS, ≤ 24 h manual · **zero** broadcasts from an unverified domain · filtered-inbox placement no worse than the platform domain · **zero** mail outages from a lapsed domain without ≥ 30 days of warnings · ≥ 30% of active tenants live on own domain within two quarters of launch (to be validated against F11).

## 4. Acceptance criteria

- **FT1-AC-1** An owner connects an owned domain with no manual DNS edits when the DNS host supports delegated setup; otherwise sees exact records, re-checked until each is observed. Neither path shows the words DKIM, SPF, DMARC or MX.
- **FT1-AC-2** `sending_domain` takes effect only after DNS, provider verification and the loop canary pass. A domain missing DKIM gets **zero** broadcasts and the owner sees why; the resolver refuses an unverified domain (fail-closed) — a column value alone is never trusted.
- **FT1-AC-3** Each domain is bound to exactly one tenant. Mail to any address on A's domain resolves only to A; `cust-<B's slug>@<A's domain>` is dropped and audited.
- **FT1-AC-4** DMARC gate, rate gate and webhook signature check apply identically on tenant domains; a spoofed-From test to a tenant domain is quarantined with zero side effects.
- **FT1-AC-5** Every platform address and token issued before a tenant moved (subscribe, `+confirm-`, `+file-`, `+unsub-`) keeps working; tested with pre-move tokens.
- **FT1-AC-6** The unsubscribe path in every broadcast stays routable if the tenant domain lapses or loses DNS; simulated expiry still processes an unsubscribe.
- **FT1-AC-7** A daily check of records, verification and expiry notifies the owner (digest + immediate) on drift, de-verification or expiry within 30 days; on failure sending falls back to the platform domain automatically, audited and shown.
- **FT1-AC-8** `assertMailDomainConsistency` is replaced by an explicit tested rule: the platform domain is the only shared domain; a tenant domain is unique and is not, nor sits under, the platform domain; provisioning against a mismatched `PLATFORM_MAIL_DOMAIN` still refuses, and a test shows it firing.
- **FT1-AC-9** Complaint and bounce rates are tracked per sending domain; a domain over threshold pauses automatically before it can affect the shared provider account.
- **FT1-AC-10** (Buy-through-us.) Purchase requires name screening against confusables and protected brands (IDN homographs refused), the owner's explicit click on price, renewal terms and registrant, idempotency (no double buy or charge on retry), and no partial state on failure.
- **FT1-AC-11** Every connect, purchase, DNS change, verification change and fallback is audit-logged with actor and timestamp.

## 5. Invariants touched (only stricter)

No PRD §9 control is relaxed. Added: **never send from an unverified domain** (observed, not configured); **unsubscribe survives domain loss**; **tenant binding by domain** joins the trust rules that hold at every entrance.

## 6. Risks (ranked)

1. **Value unproven, possibly negative** — fresh-domain reputation, unverified filter mail scanning. *Mitigate:* the POC first.
2. **Shared provider-account reputation** — one abusive tenant domain pauses the SES/Brevo account for all. *Mitigate:* FT1-AC-9; advisor on tenant-isolation options.
3. **Lifecycle → outage + legal exposure** — lapsed domain = silent outage and failed unsubscribes at ₪1,000/msg. *Mitigate:* FT1-AC-6/7.
4. **Abuse through us** — look-alike/phishing domains under our reseller account. *Mitigate:* FT1-AC-10; buy-through-us last.
5. **New entrance to tenant resolution.** *Mitigate:* FT1-AC-3/4 and a red-team pass.
6. **BYOD DNS mess** — existing SPF, `p=reject`, hosts without APIs. *Mitigate:* subdomain + live checking.

## 7. Dependencies on the current system

A12 + `apps/api/src/domain/tenant/senderIdentity.ts`, `resolveAddress.ts` (the seam) · `provision.ts#assertMailDomainConsistency`, architecture §11 · `scripts/create-tenant.ts` (routes) · runbook §2 and `deploy/hetzner/README.md` DNS (the manual steps being automated) · FD-3 (SES identity model) · A7, F1, F5 · daily digest (`11-ux-flows.md §4.11`).

## 8. Open founder questions

- **F11** Is the goal brand, reputation isolation, or memorable inbound addresses? Decides whether the MVP is outbound-only (recommended) or starts with inbound.
- **F12** For bought domains: does the platform own the apex (no owner mailbox), or does mail live on a subdomain, leaving the apex for the owner's site/mailbox?
- **F13** Registrant of record and payer: customer-as-registrant with pass-through billing, or platform-as-registrant (more lock-in, more liability)? What happens to mail when a renewal payment fails?
- **F14** Must `.co.il`/`.org.il` (and Hebrew IDNs) be supported at launch? This may rule out generic registrar APIs.
- **F15** Is a domain **mandatory for every tenant** or **offered to every tenant**? Mandatory reverses the 2026-09-07 zero-setup lock.

## 9. Recommended next gates

1. **Prototyper (POC):** the same broadcast from the warmed platform domain and from a freshly registered domain into real filtered inboxes; compare placement. Settles risk 1 cheaply.
2. **Advisor:** registrar/reseller liability, `.co.il` feasibility, provider-account reputation isolation under SES.
3. **Architect:** the domain-binding model replacing `assertMailDomainConsistency`; the domain state machine with every reader and writer of its health state enumerated (lessons, Round 16); how per-domain identities map onto the post-FD-3 outbound port.
4. **Product designer:** a Hebrew, jargon-free connect flow and status card.
