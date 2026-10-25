# AI Red Team — Step 4 adversarial gate, Swenlly System 1

**Target:** the automation that acts on untrusted inbound email (`docs/05-kickoff-brief.md` names
"the inbound-email / spoofing surface" as this gate's).
**Question:** can I make the automation misbehave — subscribe someone who did not ask, get a file I
should not have, redirect a file, exhaust a tenant, make the owner see a false picture, or make the
system send something it must never send?
**Verdict: the gate FAILS.** One Critical, one High, four Medium, two Low. The Critical is a total
bypass of the DMARC auth gate, and every downstream control that trusts "the verified `From`"
collapses with it.

**Regression suite:** 8 files, 23 assertions, **21 failing** against the merged tree.

| id | file (already in `apps/api/test/acceptance/`) | severity |
|---|---|---|
| RT-01 | `RT-01.auth-results-field-forgery.test.ts` | **Critical** |
| RT-02 | `RT-02.slug-suffix-hijack.test.ts` | **High** |
| RT-03 | `RT-03.self-test-narration-poisoning.test.ts` | Medium |
| RT-04 | `RT-04.unmetered-quarantine-flood.test.ts` | Medium |
| RT-05 | `RT-05.rate-gate-sender-identity.test.ts` | Medium |
| RT-06 | `RT-06.confirm-allowlist-escalation.test.ts` | Medium |
| RT-07 | `RT-07.unsub-token-sender-binding.test.ts` | Low–Medium |
| RT-08 | `RT-08.webhook-triple-body-binding.test.ts` | Low (conditional) |

> **Housekeeping note.** RT-01…RT-07 were swept into commit `bbffd89` ("Code review gate: report")
> by another agent's `git add -A` while this gate was still running; RT-08 is untracked. They are
> **failing by design** and will turn `npm run test:ac` red until Trust & Safety patches land. That
> is the gate working (CLAUDE.md §4), but the orchestrator should decide deliberately whether to
> hold them out of tree until the fixes are in. Canonical copies are also in this session's
> scratchpad.

---

## 1. Successful attacks

### RT-01 — CRITICAL — a header the *sender* writes forges the DMARC pass

**Where:** `apps/api/src/adapters/mailgun/authResults.ts`, `readAuthResults` step 1.

The file's own docstring says the authserv-id rule "is the ENTIRE defense" and calls this "the
single most attackable function in the system". It implements that rule — but **only on the header
path**. The field path above it returns the verdict verbatim:

```ts
for (const name of STRUCTURED_FIELD_NAMES) {          // 'authentication-results', 'x-mailgun-…'
  const raw = fields.get(name);
  …
  const p = parseAuthenticationResults(trimmed);      // parsed, but `authservId` is never compared
  return { spf: p.spf, dkim: p.dkim, dmarc: p.dmarc, dmarcFromDomain: p.dmarcFromDomain,
           source: 'field', raw: trimmed, ambiguous: false };
}
```

What makes that safe is the assumption in the comment above it — "data Mailgun computed, not text
the sender wrote" — and that assumption is the one the file itself marks **UNVERIFIED (§10.1)**.
It is false. For a fully-parsed Mailgun route, **Mailgun posts every MIME header of the incoming
message as its own form parameter** alongside the synthetic ones; that is precisely why
`message-headers` exists at all ("not all web frameworks support multi-valued keys"). A sender who
puts

```
authentication-results: spoofed-relay.attacker.example; dmarc=pass header.from=shop.co.il
```

into their own outgoing message therefore supplies `fields['authentication-results']` themselves.
Header names are case-insensitive in RFC 5322, so writing it lowercase matches the `Map` lookup
exactly. All three shapes the reader accepts are forgeable: an A-R value with a foreign
authserv-id, one with no authserv-id worth the name, and the JSON shape.

**Impact — measured, not argued.** With `scenarios.dmarcAbsent()` (the provider supplied no
evidence of its own) plus one appended field:

- a subscriber row and a pending consent record are minted for an address that never wrote, and
  the confirmation mail goes out in the tenant's name — the ₪1,000/message exposure the whole
  double-opt-in design exists to avoid;
- a `+file-` request from a spoofed `From` produces a `file_requests` row and **delivers the
  file**. AC-F3 ("share only to the verified From") is intact; it is the word *verified* that is
  no longer true.

**Second, independent half of the same finding.** Even with the field path fixed, the header path
is not safe in production: `mx.mailgun.org` is a shared, guessable default, not a secret, and
Mailgun is documented to record its own checks in `X-Mailgun-Spf` / `X-Mailgun-Dkim-Check-Result`
— i.e. it may never stamp an `Authentication-Results` header at all. If ours is absent, the only
A-R header in the message is the attacker's, and `readAuthResults` will read it as ours.
`scenarios.dmarcHeaderInjectedOnly` covers a *foreign* authserv-id; **nothing covers the attacker
simply writing ours.** RT-01 case 7 is that case.

**Why nothing else catches it:** `evaluateAuthGate` is correct and fail-closed — it faithfully
enforces a verdict that was already the attacker's. Every gate below it (`handleSubscribe`,
`handleConfirm`'s B2 rule, `handleFileRequest`'s AC-F3 rule) is expressed in terms of
`message.fromAddress`, which the auth gate is supposed to have earned.

**Trust & Safety, first thing to fix, before anything else on this list:**
1. apply the authserv-id rule on the field path too, identically;
2. do not read a bare `authentication-results` field at all — a name a sender can occupy is not a
   channel. Read only a name Mailgun is *known* to control and known to strip on input, and
   confirm that behaviour against a live payload before trusting it;
3. treat "our own MX stamped nothing" as `absent`, not as "whatever A-R header is present";
4. `AuthResults.ambiguous` is computed and then never consumed — `evaluateAuthGate` returns
   `ok: true` on an ambiguous pass. Either make it fail-closed or delete it, because a signal no
   control reads is a comment pretending to be a defence.

### RT-02 — HIGH — a tenant slug ending in a reserved intent word hijacks another tenant's address

**Where:** `domain/tenant/resolveAddress.ts` `parseLocalPart`, and `tenants_slug_check` in
`db/migrations/0002`.

A13 accepts `-` as well as `+` as the separator. For `cust-shop-subscribe@`, `parseLocalPart`
emits the **dash** candidate (`slug=shop`, intent `subscribe`) *before* the **bare** candidate
(`slug=shop-subscribe`), and `resolveAddress` returns the first candidate whose slug exists.
Nothing reserves the five intent words in the slug namespace — the CHECK is only
`^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$`, and `shop-subscribe` is 14 characters, comfortably legal.
(The token-bearing forms `-confirm-<26>`, `-file-<26>`, `-unsub-<26>` overflow the 32-char limit,
so `-subscribe` is the reachable one — one is enough.)

Measured with tenants `shop-subscribe` (registered first) and `shop`:

- an **empty** message to `cust-shop-subscribe@` — tenant B's own bare catch-all — enrols the
  sender on **tenant A's** list and mails them a confirmation branded as tenant A. The body is
  irrelevant: the dash reading is an *address* intent, so no keyword is needed;
- the sender's address, their message text and their DMARC verdict land in **tenant A's**
  `consent_records` and tenant A's dashboard. RLS never sees this: the wrong tenant was resolved
  *before* any policy applied;
- tenant B's catch-all is unreachable for as long as tenant A exists — so registering slug `X`
  **after** `X-subscribe` steals `X-subscribe`'s inbound mail.

**Fix:** reserve the intent words in the slug namespace (a CHECK constraint plus a signup-time
refusal), or rank `bare` above `dash` when the bare slug resolves. The second is the smaller
change and matches the parser's own stated principle that the address's own tenant is the more
specific reading.

### RT-03 — MEDIUM — anyone can make the owner's self-test report "blocked"

**Where:** `domain/dashboard/selfTest.ts` `readSelfTest`; `domain/inbound/pipeline.ts` stage order.

The self-test is, in the design document's own words, the highest-leverage mechanism in the
product: it is how the owner learns to trust the automation. `readSelfTest` narrates it from
`inbound_messages WHERE from_address = <owner> AND received_at >= armed − 2min`, `ORDER BY
received_at ASC LIMIT 20`, and sets `status = 'blocked'` if **any** of those rows failed the auth
gate.

`inbound_messages.from_address` is the **claimed** `From`, written at webhook time before the auth
gate runs. And the rate gate is stage ③, *behind* the auth gate at ② — so a message that fails
DMARC is never counted against any limit. Spoofing the owner's own address is both free and
unmetered, and the owner's address and tenant slug are printed on the dashboard and embedded in
every address the product publishes.

Measured: 21 spoofed messages, then the owner's genuine one. The screen reports `status:
'blocked'`, shows 41 lines of `received`/`blocked` naming the owner as unverifiable, and the
owner's real message **does not appear at all** — it fell off the far end of `LIMIT 20`. The one
line that does appear from the genuine run is `confirmation_sent`, so the owner is told mail went
out for a message the screen never acknowledges receiving.

**Fix:** drive the narration from rows that passed the gate plus a *count* of refusals, not from
an unauthenticated row; order `DESC` and reverse, so the newest run is the one that survives the
limit.

### RT-04 — MEDIUM — spoofed mail is the cheapest traffic and the only unmetered traffic

**Where:** `pipeline.ts` stages ②/③; `domain/audit/anomalies.ts`.

The stage order is right and must not change — a spoofed message must never reach tenant data.
The uncosted consequence is that the refusal path has no meter of its own. Every quarantined
message writes an `inbound_messages` row, an `inbound_quarantine` row, an `audit_log` row and an
anomaly keyed `sender:<sha256 of the CLAIMED From>`.

The `anomalies_open_key` index is what turns "a 200-message bomb into ONE dashboard row"
(AC-I4) — but it collapses on the scope key, and **the attacker picks the scope key by picking
which address to forge**. Measured with every limit set to 5: 24 spoofed messages from 24 forged
victims produced **24 quarantine anomalies, 24 permanent audit rows, and zero rate-limited drops**.
`audit_log` is append-only (`forbid_update_delete`), has no `purge_after` column and no retention
function in `0009_retention.sql` — it is the one of the four tables that never comes back. The
same shape exists one stage earlier with `inbound.unresolvable`, whose scope key is the raw
recipient string.

**Fix:** meter the pre-auth path on something the sender cannot vary freely (source IP / the
provider's connecting host / the sending domain), and cap the anomaly scope-key cardinality per
tenant per window — after N distinct forged senders, collapse to one `inbound.spoof_flood` row.

### RT-05 — MEDIUM — one mailbox drains a tenant's whole inbound budget

**Where:** `domain/inbound/rateGate.ts` `scopesFor`.

The sender scopes are keyed on `sha256(lowercased address)`. AC-I4's cross-tenant property is
genuinely satisfied. What is not bounded is one *actor*: nothing maps `attacker+1@evil.example`,
`attacker+2@…`, `a@evil.example`, `b@evil.example` back to one person. Sub-addressing is delivered
to one mailbox by every major provider, and a fresh local part at an attacker-owned domain is free
and passes DMARC exactly as the last one did. So `RATE_LIMIT_SENDER` (20) and
`RATE_LIMIT_SENDER_TENANT` (10) are per-*string*.

Measured with limits sender = sender|tenant = 4, tenant = 12: 12 messages from one mailbox's
sub-addresses, **zero throttled**; then 12 burner local parts at one domain spend the tenant
bucket, and the next genuine reader is dropped in silence — no bounce, no auto-reply, by design.
One domain buys a tenant-wide inbound outage: no subscribes, no confirmations, no unsubscribes,
no file requests.

**Fix:** add a `domain:<sending domain>` scope, and key the sender scope on the sub-address-
stripped local part as well as the raw one. `+` and `-` are both already understood by this
codebase's own address grammar.

### RT-06 — MEDIUM — A3's confirm step protects a tenant's files exactly once

**Where:** `domain/files/confirmRequest.ts` → `addToAllowlist(tx, tenant.id, from, …)`.

A3's stated value is that it "closes the one hole the share-to-verified-From property does not: a
leaked or forwarded `+file-` token". The confirmation completes by adding the address to a
**tenant-scoped, non-expiring** allowlist, because UX §4.6 says "the step never repeats for them".
`evaluateTrust` then returns `allowlist` for that address against **every file the tenant owns**.

The ladder, measured end to end:

1. obtain one `+file-` token. The cheapest source is the product itself — a file block is pasted
   into a broadcast, so every subscriber's mailbox holds one and forwarding it is a normal thing;
2. request that file, receive the confirmation (which names *one* file: the template interpolates
   `fileName` and `fileSize`), reply `כן`. Intended flow, works;
3. a token for a **different** file — one the address was never sent and never confirmed anything
   about — is now served immediately, `state = granted`, `trust_basis = 'allowlist'`, **no
   confirmation step at all**.

The consent given was for one named file; it is spent as a standing credential for the tenant's
whole library, and A3's per-file `confirmed` basis is laundered into a tenant-wide one, so the
audit trail no longer says why the stranger was served.

**Fix:** scope the allowlist entry to the file (or give it an expiry). The step then costs an
attacker one round trip per file, which is what A3 promises.

### RT-07 — LOW–MEDIUM — the unsubscribe token has no sender binding

**Where:** `domain/subscribe/unsubscribe.ts`.

Two sibling controls are explicit that a token is not an identity: decision **B2**
(`subscribe/confirm.ts`: "a token can be forwarded or leaked", so a confirmation must come from
the subscriber's own address) and **AC-F3** (the file goes to the verified `From`, never to the
token holder). The unsubscribe path does not apply it: given `+unsub-<token>@` it calls
`findSubscriberByUnsubToken` and acts on whoever the token names, never comparing
`input.fromAddress`. The token is not secret in practice — decision F1 puts a pre-filled
`mailto: cust-<slug>+unsub-<token>@` button in every broadcast footer, so it sits in the
recipient's mailbox and travels with any forward.

Measured: a DMARC-verified stranger sends one blank mail and the subscriber is set
`UNSUBSCRIBED`, a suppression row is written, their consent record is revoked, and the platform
mails the victim *"הוסרתם מרשימת התפוצה של shop publishing"* — a message the attacker put in a
third party's inbox.

The failure direction is "less mail", which is why **E3** accepted the same shape on the HTTP
one-click route. This is the *email* path, it is not the RFC 8058 flow, and no decision record
covers it. At minimum it should be a recorded, reasoned acceptance rather than an omission — and
the ack mail should not be sent to an address that did not ask.

### RT-08 — LOW (conditional) — the webhook signature authenticates a triple, not a message

**Where:** `adapters/mailgun/inbound.ts` `verifySignature`; `db/migrations/0009_retention.sql`
`purge_expired_webhook_nonces()`.

Mailgun signs `timestamp + token` and nothing else, so one valid triple authenticates **any body**
for the 300 seconds `maxSkewSeconds` allows. Two controls close that, and they are measured
against two different clocks:

- freshness — `|clock.epochMs()/1000 − timestamp| ≤ 300`, on the **injected application clock**;
- the nonce — `webhook_nonces.seen_at` is written from the injected clock and deleted by
  `seen_at < now() - interval '600 seconds'`, i.e. the **database clock**.

`docs/lessons.md` already carries this defect class from Phase 7 ("mixing `now()` and an injected
clock in one comparison is a silent no-op"). Here the mixture is inverted and the consequence is
worse than a no-op: the windows are sized to abut **exactly** (validity ends at `ts+300` =
`seen+600`), so the margin is zero. Any skew in which the database clock leads the application
clock deletes the nonce while the triple is still fresh.

Demonstrated by driving the two clocks apart deliberately: after the retention sweep runs, an
observed triple grafted onto a completely different body is accepted `200` and processed — a fully
forged inbound subscribe for an address that never wrote. The exploit is not "the attacker moves a
clock"; it is that nothing keeps these two clocks together and there is no margin between them.
What the attacker needs on top is one observed triple (a proxy log, a mirrored request, an error
report carrying the form fields).

**Fix:** write `seen_at` from SQL `now()` (the same clock that sweeps it), and give the nonce a
life of at least 4× the skew window.

---

## 2. Attempted and blocked — and by which control

| attack | outcome | the control that held |
|---|---|---|
| forged A-R **header** with a foreign authserv-id, with and without a real one | blocked | the authserv-id rule, header path (`readAuthResults` step 2) |
| two A-R headers claiming our id, ours first | blocked — the topmost (`fail`) wins | header order + `mine[0]` |
| authserv-id look-alikes: `mx.mailgun.org.`, `mx.mailgun.org.evil.example`, `"mx.mailgun.org"` | blocked | exact string equality after lowercasing |
| `dmarc = pass` (spaces), unknown keywords, `temperror`/`permerror` | blocked → `unparseable` | `toVerdict` has no "unknown → allow" branch |
| alignment: `co.il` vs `victim.co.il`, `il` vs `victim.il`, `notvictim.co.il` | blocked | `organizationalDomain` + the IL multi-label suffix set |
| `From` tricks: display-name spoof (`victim@bank.co.il <attacker@evil.example>`), quoted local part `<"a@evil"@bank.co.il>`, two addresses, group syntax, `x@[192.0.2.1]` | blocked | `parseAddress` returns `null` → `from_unparseable` → quarantine; `fromDisplayName` is parsed and then never stored or rendered |
| address grammar: double-plus `+file-<t>+confirm-<n>`, token with trailing junk, `+nonsense`, `++`, unicode-confusable slug, uppercase | blocked | `TOKEN_PATTERN` + `SLUG_PATTERN`, and the deliberate refusal to downgrade a bad `+` reading to the bare address |
| **file token of tenant A presented on tenant B's address** | blocked | tenant-scoped `findFileByRequestToken`; a rejection mail to the verified sender only |
| **confirm token of tenant A presented on tenant B's address** | blocked | tenant-scoped lookup → `inbound.dropped`, subscriber stays PENDING |
| unknown confirm token | blocked, and **no reply** | `handleConfirm` refuses to confirm or deny that a token is live |
| **two concurrent confirmations of the same token** | blocked — one welcome, one consent record | (see note below) |
| `Reply-To` / `Return-Path` / `Sender` / `Cc` / `Bcc` / `Delivered-To` / `X-Original-To` / body address, singly and all at once | blocked | AC-F3: `verifiedFrom` is the only address input of `handleFileRequest` |
| body naming another file, its token, or its UUID | blocked | AC-F2: the classifier never reads a file identity from the body |
| `שוב` forcing a disabled or over-large lane | blocked | `preferLane` only *reorders*; `isEnabled`/`canCarry` still gate |
| Hebrew matcher false positives: `לא`, `לא כן`, `כן, אבל תסירו אותי`, `אל תסירו אותי`, `נכון`, `כן ok`, bottom-posted replies under every quote marker | blocked | D6: normalize, then match a **closed set** on the whole reply |
| bidi/ZWJ/niqqud/emoji smuggling into `כן` | works as designed (they normalize away) and cannot manufacture a false positive | the normalizer strips, the closed set decides |
| unsubscribe keyword inside a quoted reply | blocked | `stripQuotedAndSignature` + whole-string match |
| forwarded-chain `כן` (`---------- Forwarded message ---------`) | blocked — reads as `unreadable`, one clarification, stays PENDING | closed-set match |
| an attacker-chosen 200-character local part in a template line | blocked | `wrap72` → `hardSplit` (lesson 22 was fixed properly) |
| rejection-mail amplification across N tenants | not an attack — every refusal goes to the **verified** sender, i.e. the attacker's own mailbox | AC-I2's "a quarantine sends no mail" + the 1/hour suppression |

**Note on the concurrent double confirmation.** My race produced one welcome and one consent
record. The code-review gate (`docs/review/21-code-review.md`, committed during this run) reports
a real interleaving in which the loser proceeds as if it won. I could not reproduce it through the
webhook path — the worker drains it serially — so treat that finding as theirs, not as contradicted
by mine.

---

## 3. What I could not attempt without live infrastructure

Stated plainly, because the Critical finding turns on exactly this class of unknown:

- **The real Mailgun payload.** RT-01's premise — that Mailgun posts sender-written MIME headers as
  form parameters, so `fields['authentication-results']` is attacker-controlled — rests on Mailgun's
  documentation and on the Anymail community docs ("Mailgun posts all MIME headers into the app as
  POST parameters in addition to synthetic parameters like `recipient` or `stripped-text`"), not on
  a captured payload. `documentation.mailgun.com` is blocked from this environment. **The code-level
  half of the finding does not depend on it at all**: the field path applies no authserv-id check,
  which contradicts the module's own stated invariant and is wrong regardless of who can reach the
  field. Phase 9 must capture one live payload and re-record `test/fixtures/providers/manifest.json`.
- **Whether Mailgun stamps an `Authentication-Results` header at all**, or only
  `X-Mailgun-Spf` / `X-Mailgun-Dkim-Check-Result`. If the latter, RT-01's second half is not a
  hypothetical: the only A-R header in the message is the attacker's.
- **Whether Mailgun strips sender-supplied `X-Mailgun-*` headers on input.** Assumed, unverified,
  and the second `STRUCTURED_FIELD_NAMES` candidate depends on it.
- **A message with two `From:` headers.** Our parser reads the `from` *field*, so a duplicate `From`
  header in `message-headers` is inert here; in production Mailgun would post `from` twice and our
  multipart reader is last-wins, while a DMARC evaluator conventionally uses the first. Both would
  have to be in the same organizational domain for the divergence to matter, so I rate it low — but
  it is untestable against fakes.
- **Real DMARC alignment on a received message** (AC-B2), already on the live-credential list.
- Anything requiring a real Google/Zoho/Brevo credential: silent share degradation
  (`shareCapSilent`, C6), the real quota threshold, real bounce/complaint event shapes.

---

## 4. The one defense I would strengthen first

**RT-01.** Everything else on this list is a bounded misbehaviour — one tenant's mail misrouted,
one owner's screen lying, one list drained, one extra file. RT-01 is the load-bearing beam: the
product's entire safety story is "we act only on a DMARC-verified `From`", and that sentence is
currently decided by a string the attacker types into their own message. Fix the field path's
missing authserv-id check first, then decide — against a captured live payload, not against a
comment — which field name is actually provider-controlled.

Second priority is **RT-02**, because it is a one-line constraint and its blast radius is a
cross-tenant consent record, which is the one artifact this product cannot un-write.
