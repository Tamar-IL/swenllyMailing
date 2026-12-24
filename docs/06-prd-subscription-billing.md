# PRD — Swenlly Subscription Billing (Monthly Plans)

**Status:** Approved for build — founder decision 2026-10-25: *"match the system to a
subscription model, with monthly payment."*
**Owner:** Product Manager · **Date:** 2026-10-25
**Precedence:** Same rank as `01-prd-email-marketing.md`. Where this PRD and `01` touch the same
behavior, `01`'s **safety & consent invariants (§9) always win** — billing may never weaken them.
**Grounded in:** `research/01 §6` (business-model options: *"flat monthly per sender … likely the
best first monetization"*), `01-prd §2` (the buyer), `research/03` (safety controls),
`research/05 §4` (sending-provider economics).

> **One-line thesis.** The buyer — a Haredi business, org, or creator — already pays a fixed
> monthly fee for a דיוור system. Swenlly sells exactly that: **one flat monthly plan per
> customer, tiered by active subscribers, broadcast sends, and file storage**, billed automatically in ₪ with a proper
> Israeli tax invoice — and, like everything else in this product, **the billing path itself
> must work from inside the filter.**

---

## 1. Problem

- `01-prd` defines *what* the customer gets but not *how they pay*. Without billing there is no
  business, no abuse brake on free sending, and no cost ceiling per tenant.
- Every customer action costs us money (Brevo/SES sends, Drive/Zoho storage, Mailgun inbound).
  Unmetered usage on a shared sending domain also puts **every tenant's deliverability** at the
  mercy of one heavy or abusive sender (`01-prd §10`, secondary risks).
- **The filter applies to the buyer too.** Many customers browse on NetFree/Rimon themselves. A
  checkout or "update your card" page hosted on an unwhitelisted payment domain **will not
  load** — the same failure mode that breaks Mailchimp (`01-prd §1`). A billing design copied
  from a generic SaaS would silently lock out a large share of the market.
- Israeli law shapes the design: a business must issue a **tax invoice / receipt** for every
  charge; prices shown to consumers must include VAT; and recurring ("continuing") transactions
  carry **cancellation-right** obligations under the Consumer Protection Law (some creators are
  individuals, not businesses — design for the stricter case). **All legal points in this PRD
  are pending legal review** (§11 Q7); where they conflict with a reviewed opinion, the opinion
  wins and this PRD is updated.

---

## 2. Users

| Actor | Need |
|---|---|
| **Customer (account owner)** | Pick a plan, pay monthly without thinking about it, see what they're using, get a tax invoice by email, upgrade/downgrade/cancel easily — all of it working on a filtered connection. |
| **Recipients** | Must be **unaffected** by the customer's billing state wherever consent law or basic decency is involved (unsubscribe always works; confirmations are never blocked mid-flow). |
| **Swenlly operator (founder/support)** | See MRR, failed payments, who's past due; take a payment by phone for a customer who can't reach a payment page; issue refunds/credits. |

---

## 3. Goals & non-goals

**Goals**
1. Every tenant is on exactly one plan; paid plans renew **monthly**, charged automatically.
2. Plan limits (active subscribers, monthly broadcast sends, file storage) are enforced
   **predictably** — the customer is warned before a limit, never surprised by a half-sent
   broadcast or a silently dropped subscriber.
3. Billing works for a customer on **filtered internet** (see §6 — the "filter-proof billing"
   requirement).
4. A compliant Israeli tax document is issued and **emailed** for every successful charge.
5. Billing state can **never** cause a consent/compliance violation (§8 invariants).

**Non-goals (this release)**
- Annual plans / annual discount (fast-follow; the data model must not preclude it).
- Pay-as-you-go / per-message overage billing (we block-and-upsell instead — §5.3).
- Multiple currencies (₪ only), coupons engine, referral credits, reseller billing.
- Team seats (still a non-goal in `01-prd §3`).
- Storing or processing card data ourselves — **ever** (PCI: hosted fields/page + token only).

---

## 4. Plans (proposed — prices are an open question for the founder, §11 Q1)

One feature set on every plan; tiers differ **only by limits**. This keeps the product simple to
explain to a non-technical owner and avoids locking safety features behind a paywall.

| Plan | Price / month (₪, **incl. VAT**) | Active subscribers | Broadcast sends / month | File storage |
|---|---|---|---|---|
| **ניסיון — Trial** (30 days, no card) | 0 | 500 | 2,500 (total for the trial) | 2 GB |
| **בסיסי — Basic** | 89 | 500 | 5,000 | 2 GB |
| **עסקי — Business** | 179 | 2,500 | 25,000 | 10 GB |
| **מקצועי — Pro** | 349 | 10,000 | 100,000 | 50 GB |
| **ארגונים — Custom** | by quote | above Pro | above Pro | above Pro |

- **Prices are displayed VAT-inclusive** everywhere (legally required toward consumers, harmless
  toward businesses; the invoice itemizes VAT). The VAT rate is **configuration, not code**.
- Prices and limits live in a `billing_plans` table, versioned — changing a price creates a new
  plan version; existing customers keep their version until explicitly migrated with notice.
- A **non-profit (עמותה) discount** is likely (`research/01 §6`) — see §11 Q3.
- **Trial = Basic's list size** (founder 2026-10-25: 500 subscribers for a 30-day trial), so a
  trial customer can grow the same list they'd keep on Basic and upgrade without losing anyone.
- **Own Google Drive connection** (the opt-in tier already built on the build branch, decision
  FD-1) is **included on every plan, including the trial** — **founder decision 2026-10-25** —
  consistent with "tiers differ only by limits." Files
  stored on the customer's own Drive do **not** count toward Swenlly storage. When a full or
  revoked customer Drive falls back to the central account (founder question F8), the fallback
  copies **do** count toward the plan's storage limit — proposed answer to F8, see §11 Q8.

### What counts against a limit
- **Active subscribers** = subscribers in `ACTIVE` state. PENDING, UNSUBSCRIBED, and bounced
  addresses do **not** count (otherwise forged sign-ups would cost the customer money).
- **Broadcast sends** = recipient-messages of customer-composed broadcasts accepted by the
  outbound provider.
- **Never metered** (always free, never blocked by quota): subscribe confirmations, welcome
  emails, unsubscribe confirmations, file-request replies, and billing/system emails. Metering
  or blocking these would either break a recipient mid-flow or punish the customer for legally
  required mail.

---

## 5. Lifecycle & behavior

### 5.1 Account state machine
Every state has an entry edge, an exit edge, and a data-retention end.
```
 sign-up (no card) ──▶ TRIALING ──(choose plan + pay)──────────────────────────▶ ACTIVE
                          │  └─(owner cancels)──────────────────────────────────▶ CANCELED
                          ▼ trial ends unpaid
                     TRIAL_EXPIRED ──(pay)──▶ ACTIVE
                          └─(30 days unpaid)──────────────────────────────────▶ CANCELED

 ACTIVE ──(renewal charge fails)──▶ PAST_DUE ──(retry succeeds / card updated)──▶ ACTIVE
   │                                  └─(grace exhausted)──▶ SUSPENDED
   │                                                           ├─(pay / card updated)──▶ ACTIVE
   │                                                           └─(30 days suspended)───▶ CANCELED
   └─(owner cancels; also from PAST_DUE)──▶ ACTIVE/PAST_DUE + cancel_at_period_end flag
                                              └─(period end / PAST_DUE: grace end)────▶ CANCELED

 CANCELED ──(reactivate + pay within 90 days)──▶ ACTIVE (data restored)
     └─(90 days)──▶ PURGED (only the minimal compliance record of §8 remains)
```
- **PAST_DUE grace:** 7 days. Retries run on days 1, 3, 5, and 7 after the failed renewal
  (day 0 = the moment the renewal was declined — not the period start, so a renewal that ran late
  after an outage still gets the full grace), each followed by a dunning email. Canceling while
  PAST_DUE stops the retries and keeps access until the day-7 point, then CANCELED. A "pay now"
  while PAST_DUE is itself a dunning attempt (a decline counts). A failed retry on day 7 moves the
  account to SUSPENDED.
- **Paying is always possible when payment is owed.** In PAST_DUE, SUSPENDED, and TRIAL_EXPIRED
  the owner can enter a new card on the provider's hosted page (self-serve), or the operator can
  attach one by phone (§6.3). A successful charge returns the account to ACTIVE immediately.
- **Cancellation.** Default (business customers): takes effect **at period end**, with full
  access until then. **For consumers, the legal cancellation timing, refund, and channel rules
  are pending legal review** (§11 Q7). The state machine must support an **immediate cancel with
  a prorated refund** as well as cancel-at-period-end, so either outcome can be configured
  without redesign.
- **Billing anniversary:** the date of the first paid charge. For an anniversary on the 29th–31st,
  months without that day renew on their last day.
- **Upgrade = immediate**, prorated charge for the remainder of the period; new limits apply at
  once. **Downgrade = at period end**; if current usage exceeds the target plan's limits, the
  downgrade is refused with a plain explanation (no data is ever deleted to fit a plan).
- A broadcast **already in flight** when an account becomes SUSPENDED finishes. Its sends were
  reserved and paid for in the period.

### 5.2 What each state allows

| Capability | TRIALING / ACTIVE | PAST_DUE (grace) | SUSPENDED / TRIAL_EXPIRED | CANCELED (retention) |
|---|---|---|---|---|
| Send broadcasts | ✅ (within quota) | ✅ | ❌ | ❌ |
| Inbound subscribe → confirmation → ACTIVE | ✅ | ✅ | ✅ (still processed; owner notified) | ❌ "list closed" auto-reply (DMARC pass + rate-limited only); no PENDING row; a late "כן" to an earlier confirmation activates nothing, sends no welcome, and is logged "account closed" |
| **Unsubscribe (reply-based)** | ✅ | ✅ | ✅ | ✅ **always, until purge** |
| File requests (Button B) | ✅ | ✅ | ✅ (existing files only) | ❌ polite auto-reply |
| Upload new files | ✅ (within storage) | ✅ | ❌ | ❌ |
| Dashboard, consent-proof export, invoices | ✅ | ✅ | ✅ | ✅ (read-only) |

Rationale: suspension stops the thing that costs us money and carries risk (outbound
broadcasts) while **never breaking a recipient who is mid-flow** or withholding a customer's
legal proof of consent. Unsubscribe is honored in every state — it is a legal duty, not a
feature.

### 5.3 Limit enforcement (no surprises)
- **Warnings** at 80% and 100% of every limit: dashboard banner + email to the owner.
- **Broadcasts are all-or-nothing.** Before a broadcast is queued, the system **atomically
  reserves** its recipient count against the remaining monthly quota. If it doesn't fit, the
  broadcast is **not sent at all** and the owner sees "this broadcast needs N sends, you have M
  left — upgrade or wait until <date>." A broadcast is never partially delivered for quota
  reasons. Reservations are released only for messages the provider **rejects** at submission. A
  message the provider accepted and that later bounces still counts, because it counted as sent (§4).
- **Subscribers are never refused for being over the cap.** A person who confirmed consent is
  added even if the plan is full — up to a **10% soft overage**, after which new confirmations
  still succeed but **broadcasts are blocked** until the owner upgrades or removes contacts.
  Refusing a consenting human because of the customer's plan would be a terrible recipient
  experience and isn't the recipient's problem.
- **Storage:** uploads beyond the storage limit are refused with a clear message; existing files
  keep working.
- The monthly send counter resets on the customer's **billing anniversary**, not the calendar
  month.
- **Monthly quota and daily pacing are separate.** The build already paces large broadcasts over
  several days under a per-tenant daily send budget (decisions F6/E1). The monthly reservation is
  taken **once, for the full recipient count, when the broadcast is created**, even if delivery
  is paced across days or crosses the billing anniversary. Pacing never causes a broadcast to be
  cut off partway for quota reasons.

### 5.4 Trial
- **30 days, no card required**, Trial limits (§4): up to **500 active subscribers**, 2,500
  broadcast sends in total, 2 GB storage. Every safety control in `01-prd §9` applies
  unchanged — the trial is the most likely abuse vector (throwaway accounts blasting from our
  shared domain), so trial sends are additionally capped at **500 per day** (one full-list
  broadcast a day at most) and the first broadcast of every trial account is **held for
  operator review** before sending (sending-reputation protection for all tenants). *As built:*
  the review is per ACCOUNT — a trial account's broadcasts are refused (`trial_review_pending`)
  until an operator approves it (`scripts/billing.ts approve-trial`); self-tests are exempt.
  A wait raises an operator alert, the owner is told who approves and by when (end of the next business day: the founder's
  promise to confirm), and on approval an import the owner already approved continues by itself if its digest is unchanged.
- One trial per verified owner email / phone. Reminder emails on **day 23 and day 27** (7 and 3
  days before the trial ends), plus a line in the daily digest during the last week.

---

## 6. Filter-proof billing (the requirement that makes this ours, not a copy)

The customer must be able to **start paying, keep paying, and stop paying** from a filtered
connection. Required design:

1. **Payment provider choice is gated by a filter spike** (§10, P0). The selected Israeli
   payment service provider's hosted payment page / hosted fields domain **must be verified to
   load on NetFree and Rimon** on a real filtered device (the founder ran the same kind of test
   in `research/filter-spike/PROTOCOL.md`). A provider that fails this test is disqualified
   regardless of price.
2. **Billing state rides the daily digest.** The build already sends a daily email digest as
   the hedge for founder question F5 (a filtered buyer who can't open the dashboard; decision
   D9). The digest gains billing lines: plan, usage vs limits, next charge, and any payment
   problem — so an owner who never opens the dashboard still sees it.
3. **Every billing communication works without a link.** Receipts and tax invoices are sent as
   **PDF attachments** (attachments are filter-proof — `research/00`), not "view your invoice"
   links. Dunning emails state plainly what failed, what to do, and include the support phone.
4. **Phone fallback.** A customer who cannot reach any payment page can pay by phone: the
   operator enters the card into the provider's **virtual terminal**, which returns a token;
   Swenlly stores only the token. Card numbers never touch Swenlly systems, email, or logs.
5. **Bank standing order (הוראת קבע) — fast-follow** for customers who prefer it (§11 Q4).
6. **Cancel by email.** Consistent with the email-first product and with consumer-law
   requirements that cancellation be as easy as sign-up: the owner can cancel from the dashboard
   **or** by emailing `billing@<platform-domain>` with "ביטול". The request passes the same
   **DMARC gate** as every inbound trigger, must come from the **account owner's verified
   address**, and is confirmed by a reply ("כן") — the same pattern as double opt-in. A
   confirmation of cancellation (with the effective date) is emailed. Cancellation **by phone**
   to the operator is also accepted. *Pending legal review (§11 Q7):* whether the "כן" step
   counts as forbidden friction for consumers. If it does, the reply step is dropped for consumer
   accounts and the DMARC + owner-address check alone is used.

---

## 7. Architecture & data (guidance for the architect — not a mandate on stack)

### 7.1 Provider boundary
- A `PaymentProvider` interface (create customer, tokenize via hosted page, charge token,
  refund, issue tax document, parse + verify webhook). No provider-specific types leak past the
  adapter.
- **Provider: UPAY (upay.co.il), the Israeli card-clearing company** — **founder decision
  2026-10-25**. **Correction (2026-10-25):** the link first given,
  `https://upay-api-en.readme.io/llms.txt`, documents a *different* company's API — a crypto (USDT)
  acquiring, wallet and card-issuing platform with no ₪ card charging, no saved-card recurring
  charge and no Israeli tax invoices. It is not usable here. UPAY (upay.co.il) does not publish its
  developer API; its marketing pages describe saved-card recurring charges (הוראת קבע / tokenization)
  and an API connection. **Its developer documentation and a test account must be obtained from
  UPAY directly** before the adapter (`UpayPaymentProvider`) can be built; until then
  `PAYMENT_PROVIDER=upay` refuses to boot rather than pretend to charge.
  Before it is built, the §10 checks still apply to upay: its hosted payment page must pass the
  NetFree/Rimon filter test (AC-FP1), and the docs must confirm token-based recurring charges,
  tax-invoice issuance, webhook/callback authenticity, a sandbox, and a phone/virtual-terminal
  path. Any capability upay lacks is recorded here and filled on our side (e.g. a separate
  invoicing service), not by changing the safety rules. The interface stays, so a second
  provider can be added without touching billing logic.
- **We own the subscription logic** (state machine, proration, quotas, dunning schedule) in our
  database; the provider only charges tokens and issues documents. Rationale: Israeli PSPs'
  native "recurring" features vary widely, and quota enforcement must sit next to the send path
  anyway. Tradeoff accepted: we write a renewal scheduler.

### 7.2 Naming — avoid the "subscription" collision
This product already has **subscribers** (recipients on a list). Billing entities must never
reuse that word in code, tables, or UI copy:
- `billing_plans` (versioned plan catalog), `billing_accounts` (one per tenant: state, plan
  version, period start/end, payment token ref), `billing_charges` (each attempt: amount, VAT,
  status, provider ids), `billing_documents` (tax invoice/receipt metadata + stored PDF),
  `billing_events` (append-only webhook/event log, unique on provider event id),
  `usage_counters` (per tenant per period: sends reserved/used, storage bytes).
- Hebrew UI copy: **"מסלול"** (plan) and **"חיוב חודשי"** (monthly charge) — never "מנוי" for
  billing, since "מנויים" already means list subscribers on the dashboard.

### 7.3 Correctness requirements
- **Idempotency everywhere money moves.** Every charge attempt carries an idempotency key
  (`tenant + period + attempt`); a retried job or a duplicated webhook can never double-charge
  or double-extend a period.
- **Webhooks:** signature-verified (same rule as Mailgun ingest, `01-prd §9`), stored in
  `billing_events` before processing, processed idempotently by provider event id.
- **Daily reconciliation job** compares our charges with the provider's records and raises an
  operator alert on any mismatch. The provider is the source of truth for *money*; our DB is the
  source of truth for *entitlements*.
- **Quota reservation is transactional** with broadcast creation (row lock / conditional update
  on `usage_counters`) so two concurrent broadcasts cannot both pass a check that only one fits.
- **Money is integer agorot**, never floats. VAT rate and amounts are stored per charge as
  computed at the time (a later VAT change must not rewrite history).
- Billing actions are written to the existing `audit_log` (who changed plan/canceled, when, by
  which channel — dashboard, email, operator).

---

## 8. Safety & consent invariants added by billing (may only be made stricter)

| Invariant | Why |
|---|---|
| **Reply-based unsubscribe is processed in every billing state until data purge.** | Legal duty under the anti-spam law; a suspended account still holds the recipient's address. |
| **Consent/compliance mail is never metered and never blocked by quota or billing state** (confirmations, welcome, unsubscribe confirmations). | Breaking a recipient mid-flow or charging for legally required mail is wrong and risky. |
| **Billing state never adds a send path.** No plan, upgrade, or operator action can cause a send to a PENDING/unconfirmed address. | `01-prd` AC-S4 stays absolute. |
| **A minimal compliance record survives account cancellation and the 90-day purge** for the legal limitation period (proposed 7 years — §11 Q6): consent (address, request + confirmation timestamps and raw text) **and** opt-outs (unsubscribe timestamp + raw text, plus a suppression entry so the address is never mailed again if the account is reactivated). Operator-only access. | Proof of consent *and* proof that an opt-out was honored are the only defenses against a ₪1,000/msg claim. The retention must be weighed against data minimization under Amendment 13 (`01-prd §9`). |
| **Auto-replies from closed accounts are sent only on DMARC pass and within rate limits.** | Otherwise the "list closed" reply becomes a backscatter/spoofing channel off our shared domain. |
| **No card data in Swenlly systems.** Only provider tokens. Emails, logs, and support notes never contain card numbers. | PCI scope stays at hosted-page level; breach blast radius stays small. |
| **Email-based billing actions require DMARC pass + owner address + reply confirmation.** | Same anti-spoofing rule as every inbound trigger (`research/03`). |

---

## 9. Acceptance criteria (testable — the QA gate checks against these)

### AC-PLAN
- **AC-P1** Every tenant has exactly one billing account with exactly one plan version; a new
  tenant starts in TRIALING with Trial limits and no card on file.
- **AC-P2** Plan limits and prices are read from `billing_plans`; changing a price creates a new
  version and does not change any existing account's price.
- **AC-P3** All prices shown in the UI include VAT; each tax document itemizes net, VAT rate,
  VAT amount, and total, in agorot-exact integers, with `net = round_half_up(gross / (1 + rate))`
  and `VAT = gross − net` (so net + VAT always equals the displayed price). If the invoicing
  entity is VAT-exempt (§11 Q5), this AC is replaced by the exempt-receipt format.
- **AC-P4** Moving existing accounts to a new plan version happens only after the owner has been
  emailed a notice with the new price and effective date (default 30 days); without the notice,
  the account stays on its version.

### AC-CHARGE (recurring payment)
- **AC-C1** A customer can choose a paid plan and enter a card on the provider's hosted page;
  Swenlly stores only the returned token (assert: no PAN/CVV in DB, logs, or emails).
- **AC-C2** On each billing anniversary the renewal job charges the token once; re-running the
  job or redelivering the provider webhook produces **no second charge** and no double period
  extension (idempotency test).
- **AC-C3** Every successful charge produces a tax invoice/receipt emailed to the owner **as a
  PDF attachment**, and listed in the dashboard.
- **AC-C4** A forged/unsigned provider webhook is rejected and changes no state.
- **AC-C5** The daily reconciliation job flags a seeded mismatch between our charges and the
  provider's records.

### AC-DUNNING & STATES
- **AC-L1** A failed renewal moves the account to PAST_DUE, retries on days 1/3/5/7 with a
  dunning email each time, and moves to SUSPENDED only after the last retry fails; a success at
  any retry returns it to ACTIVE with the period correctly set.
- **AC-L2** In SUSPENDED and TRIAL_EXPIRED, broadcast sending is impossible (API and UI), while
  inbound subscribe confirmations, file requests for existing files, and unsubscribes still
  work (state-matrix test covering every cell of §5.2).
- **AC-L3** In CANCELED, a reply unsubscribe is still processed and logged; a new subscribe
  request gets the "list closed" auto-reply and creates no PENDING row.
- **AC-L4** After the 90-day retention, tenant data is purged **except** the minimal compliance
  record defined in §8 (consent **and** unsubscribe/suppression entries), which remains
  retrievable by the operator.
- **AC-L5** TRIAL_EXPIRED moves to CANCELED after 30 days unpaid, and SUSPENDED moves to CANCELED
  after 30 days. Both then follow the 90-day purge (time-travel test).
- **AC-L6** In PAST_DUE, SUSPENDED, and TRIAL_EXPIRED the owner can enter a new card
  (self-serve), and a successful charge returns the account to ACTIVE at once. A CANCELED
  account reactivated within 90 days returns to ACTIVE with its data intact, and previously
  unsubscribed addresses stay suppressed.
- **AC-L7** In CANCELED, the "list closed" auto-reply is sent only for DMARC-passing messages
  within rate limits, and a late "כן" activates no one and sends no welcome.
- **AC-L8** A broadcast already sending when the account becomes SUSPENDED completes; no new
  broadcast can start.

### AC-QUOTA
- **AC-Q1** A broadcast whose recipient count exceeds the remaining monthly sends is refused
  **before any message is sent** and shows the needed vs remaining count; a broadcast that fits
  is sent in full (no partial sends).
- **AC-Q2** Two concurrent broadcasts that each fit alone but not together: exactly one is
  accepted (concurrency test on the reservation).
- **AC-Q3** Confirmations, welcome, unsubscribe confirmations, file-request replies, and billing
  emails never increment the send counter and are never blocked by quota.
- **AC-Q4** A subscriber who confirms while the plan is at its cap is still activated; beyond the
  10% soft overage, broadcasts are blocked and the owner is told why.
- **AC-Q5** Owners receive a warning at 80% and 100% of each limit (dashboard + email); counters
  reset on the billing anniversary.
- **AC-Q6** PENDING, UNSUBSCRIBED, and bounced addresses do not count toward the subscriber limit.
- **AC-Q7** An upload that would exceed the storage limit is refused with a clear message;
  existing files keep working.
- **AC-Q8** Quota reserved for a broadcast is released only for messages the provider rejected
  at submission, never for accepted-then-bounced messages.

### AC-CHANGE (upgrade / downgrade / cancel)
- **AC-X1** Upgrade applies new limits immediately and charges the prorated difference once.
- **AC-X2** Downgrade is scheduled for period end; it is refused, with an explanation, if current
  usage exceeds the target plan's limits. No data is deleted to fit a plan.
- **AC-X3** Cancel (from the dashboard) takes effect at period end and emails a confirmation with
  the effective date; the customer keeps full access until then.
- **AC-X4** Cancel **by email** works only for a DMARC-passing message from the owner's verified
  address and only after a "כן" confirmation reply (subject to §11 Q7); a spoofed or non-owner
  request changes nothing and is logged.
- **AC-X5** An operator can cancel on the owner's behalf (phone cancellation) and can issue a full
  or partial refund or credit; each produces the matching credit tax document emailed as a PDF.

### AC-TRIAL
- **AC-T1** A trial lasts 30 days and allows up to 500 active subscribers (with the same 10%
  soft overage as §5.3); trial accounts cannot send more than 500 broadcast messages per day,
  nor more than 2,500 in total.
- **AC-T2** A trial account's first broadcast is held until an operator approves it; nothing is
  sent before approval.
- **AC-T3** A second trial is refused for an owner email or phone that has already had one.
- **AC-T4** Trial-ending reminder emails go out on day 23 and day 27, and the daily digest
  shows the days left during the trial's last 7 days.

### AC-AUDIT
- **AC-A1** Every plan change, cancel, reactivation, refund, and operator billing action writes
  an `audit_log` entry recording actor, channel (dashboard / email / phone-operator), and
  timestamp.

### AC-FILTER (filter-proof billing)
- **AC-FP1** *Release gate:* the chosen provider's hosted payment page loads and completes a test
  charge on a real NetFree **and** Rimon device (evidence recorded in `docs/research/`). Re-check
  monthly and before every provider change, since filter whitelists change (`01-prd §10` risk 1).
- **AC-FP2** No billing email requires a link to be useful: invoices are attached; dunning and
  trial-ending emails contain full instructions and the support phone in plain text.
- **AC-FP3** An operator can attach a card to an account via the provider's virtual terminal
  (phone payment) and the account becomes ACTIVE, with only a token stored.

### AC-DASHBOARD (extends `01-prd` AC-D1)
- **AC-BD1** The owner sees: current plan, state, next charge date and amount, usage vs limits
  (subscribers, sends this period, storage), and the list of tax documents (downloadable).
- **AC-BD2** The operator sees, across tenants: MRR, accounts by state, failed charges, upcoming
  renewals, reconciliation alerts — and no tenant can see another tenant's billing data.

---

## 10. P0 spikes (before building the billing adapter)

1. **Filter spike for upay** — test upay's hosted payment page on the founder's real NetFree and
   Rimon devices. Output: pass/fail evidence in `docs/research/`. If it fails, raise it to the
   founder before building (fallback: phone payment only, §6).
2. **upay capability check** against its API docs: token-based recurring charges via API,
   automatic tax-invoice/receipt issuance (incl. Israel Invoices allocation-number support for
   B2B invoices above the legal threshold), signed webhooks, sandbox, virtual terminal, fees.
3. **Sending-cost check** — the Brevo free tier (300/day platform-wide, `research/05 §4`) cannot
   carry even one Basic customer's 5,000 sends/month alongside others. Paid plans require a paid
   Brevo tier or the SES migration **at billing launch** — this turns `01-prd §11 Q1` from
   "later" into "now."

---

## 11. Open questions for the founder (unresolved — not guessed)

1. **Price points and limits.** §4 is a proposal anchored on SMB norms; validate against what the
   beachhead buyer pays Shlach Meser / פרוג-listed systems today (`01-prd §11 Q5`).
2. ~~Trial shape~~ — **resolved (founder 2026-10-25):** 30-day no-card trial with 500
   subscribers. Still open: the trial's send total (proposed 2,500) and daily cap (proposed 500).
3. **Non-profit (עמותה) pricing.** Discount percentage, and what proof of status is required.
4. **Bank standing order (הוראת קבע) at launch or fast-follow?** Some buyers in this market prefer
   it to cards.
5. **Invoicing entity.** Which legal entity (עוסק מורשה / עוסק פטור / חברה בע"מ) issues the
   invoices? This determines provider onboarding and invoice format. A VAT-exempt עוסק פטור
   cannot issue tax invoices or charge VAT, which changes §4's "incl. VAT" pricing and AC-P3.
6. **Compliance-record retention period** after cancellation (proposed 7 years). Needs
   advisor/legal confirmation, weighed against data minimization under Amendment 13.
7. **Consumer-law review of recurring billing.** Under the Consumer Protection Law, for a
   customer who is a consumer rather than a business: when must a cancellation take effect
   (possibly within a few business days, not at period end)? Is a refund owed under the
   distance-sale cancellation right? Which channels must be accepted (phone, email)? Is the
   "כן" confirmation allowed? The design supports both outcomes (§5.1). Legal input decides
   which one is configured.
8. **Own-Drive fallback cost (build-branch F8).** *Resolved in part (founder 2026-10-25):* the
   own-Drive tier is included on every plan. Still open: whether central-account fallback copies
   count against plan storage (proposed, §4), or are capped / surcharged instead.

---

## 12. Alignment with the build branch (`claude/swenlly-system-1-build-p27xzp`)

The build branch already contains working limits and surfaces this PRD must reuse, not duplicate:

| Already built | How billing uses it |
|---|---|
| `UPLOAD_QUOTA_BYTES_PER_TENANT` (2 GiB) and `UPLOAD_MAX_FILES_PER_TENANT` (2,000) — global config, flagged as "raise per the founder's pricing model" | Becomes **per-plan** values read from `billing_plans`; the config values stay as the platform-wide ceiling. The 2 GiB default equals Trial/Basic storage. |
| Per-tenant `daily_send_budget` + paced multi-day broadcasts (F6/E1) | Kept as the daily throttle; the monthly reservation sits on top of it (§5.3). |
| Daily email digest (D9) | Carries billing lines (§6.2). |
| Customer-connected Google Drive tier (FD-1), F8 open | Included on every plan (founder decision); fallback storage counted, proposed (§4, §11 Q8). |
| `audit_log` | Billing actions logged there (AC-A1). |
| Founder question F5 (filtered buyer can't reach `app.swenlly.com`) | Same root problem as filter-proof billing; the PSP filter spike (§10) should run together with the `app.swenlly.com` whitelisting check. |

**Merge note (checked with `git merge-tree`, 2026-10-25).** This branch merges into the build
branch cleanly except `docs/lessons.md`, where both branches append rows to the same table —
keep both sets of rows.

---

## 13. Implementation status (build branch, 2026-10-25)

**Built and tested** (`db/migrations/0300_billing.sql`, `apps/api/src/domain/billing/`, tests
`test/unit/billing.test.ts`, `test/acceptance/BILL-{Q,C,D,R}*.test.ts`):
- Plans as a versioned, append-only catalog (trial / basic / business / pro, §4 numbers);
  one billing account per tenant opened by a DB trigger (AC-P1, AC-P2); VAT split in integer
  agorot (AC-P3).
- Send gate: billing state, trial review, subscriber cap + 10% soft overage, and an all-or-nothing
  period-quota **reservation** under a per-tenant lock (AC-Q1, Q2, Q4, Q6, Q8, L2, T2); consent and
  transactional mail can never be metered or blocked (AC-Q3); trial 500/day feeds pacing (AC-T1).
- Uploads: plan storage limit; no new uploads in SUSPENDED / TRIAL_EXPIRED / CANCELED (AC-Q7).
- Renewal scheduler + `billing_renew` job: idempotent charges keyed on intent + card (AC-C2),
  dunning d1/d3/d5/d7 → SUSPENDED → 30 d → CANCELED, trial expiry → 30 d → CANCELED (AC-L1, L5),
  pay-now / reactivation (AC-L6), cancel at period end from the dashboard and operator (AC-X3, X5
  cancel half), audit of every step (AC-A1).
- `GET /api/billing` (AC-BD1/BD2) and `POST /api/billing/cancel`; Hebrew refusal copy in the
  composer.
- Operator CLI `scripts/billing.ts` (status, approve-trial, attach-payment for phone payments,
  start-plan, cancel). Card data is refused in the domain (Luhn guard) and by a DB CHECK (§8).
- Security: the tenant role can only READ billing; every entitlement and money write runs on the
  system role; a settled charge is immutable. `BILLING_ENABLED` is one switch (default on);
  production refuses billing-on with the fake provider, and `PAYMENT_PROVIDER=upay` refuses to
  boot until the adapter exists.

**Not built yet** (each needs an outside input or a design pass):
- The **UPAY adapter**, hosted card page, webhooks, tax-invoice PDFs and the reconciliation job
  (AC-C1, C3, C4, C5, FP1, FP3 live half) — blocked on UPAY's developer docs and test account.
- Upgrade/downgrade with proration (AC-X1, X2), refunds/credits (AC-X5 refund half), plan-version
  migration with notice (AC-P4), one-trial-per-owner (AC-T3).
- Billing emails: dunning, trial reminders (AC-T4), 80/100% usage warnings (AC-Q5), digest lines
  (§6.2), cancel by email (AC-X4).
- The 90-day purge keeping the compliance record (AC-L4), "list closed" replies (AC-L3, L7).
- The **billing screen** in the dashboard and the operator MRR view (AC-BD1 UI, BD2 operator) —
  to go through the design gate first, per the kickoff brief's design bar.
