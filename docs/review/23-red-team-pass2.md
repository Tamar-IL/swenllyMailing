# AI Red Team — pass 2: attacking the patched surface

**Target:** the eight Trust & Safety patches for RT-01…RT-08 (`docs/review/22-red-team.md`), plus
the three surfaces pass 1 never reached — the dashboard write routes, the approval queue, and the
fake-vs-real seam.
**Question:** did the fixes hold, and what did they cost?
**Verdict: the gate FAILS again.** One Critical (conditional), two High, four Medium, two Low.

Five of the eight original findings are genuinely closed. Three of the eight fixes each introduced
a new defect, and two of those are *worse than what they replaced*:

| pass-1 finding | fix verdict | what the fix cost |
|---|---|---|
| RT-01 field forgery | **partly closed, and it broke the happy path** | RT2-01 (High), RT2-02 (Critical, conditional) |
| RT-02 slug hijack | **direction reversed, not removed** | RT2-05 (High), RT2-06 (Medium) |
| RT-03 self-test poisoning | **closed in `selfTest.ts`, reopened by the RT-04 fix** | RT2-04 (Medium) |
| RT-04 unmetered quarantine | **closed by creating a weapon** | RT2-03 (High), RT2-07 (Medium) |
| RT-05 per-string sender scopes | closed | RT2-R1 (residual, Low) |
| RT-06 tenant-wide allowlist | **closed, cleanly** | — |
| RT-07 unsub sender binding | **closed on the mail path only** | RT2-08 (Low–Medium) |
| RT-08 nonce clock | **closed; residual not reachable in production** | — |

**Regression suite:** 9 files, 25 assertions, **20 failing** against the merged tree. Canonical
copies live in this session's scratchpad at
`/tmp/claude-0/-home-user-swenllyMailing/e59bb747-efce-56a1-b3da-760a8b32dad3/scratchpad/regressions/`.
They import `../../src/**` and `../helpers/**`, so they drop straight into `apps/api/test/acceptance/`
unchanged. **They are not in the tree** — pass 1's were swept into a commit by another agent while
the gate was still running, and this pass does not repeat that.

| id | file | severity |
|---|---|---|
| RT2-01 | `RT2-01.auth-source-agreement.test.ts` | **High** |
| RT2-02 | `RT2-02.authserv-id-is-not-a-secret.test.ts` | **Critical (conditional)** |
| RT2-03 | `RT2-03.preauth-domain-lockout.test.ts` | **High** |
| RT2-04 | `RT2-04.selftest-blocked-via-preauth.test.ts` | Medium |
| RT2-05 | `RT2-05.tenant-tier-fallthrough.test.ts` | **High** |
| RT2-06 | `RT2-06.dash-form-slug-capture.test.ts` | Medium |
| RT2-07 | `RT2-07.quarantine-ceiling-blinds-the-owner.test.ts` | Medium |
| RT2-08 | `RT2-08.unsub-token-oneclick-bypass.test.ts` | Low–Medium |
| RT2-09 | `RT2-09.production-guards-need-node-env.test.ts` | Medium |

---

## 1. The §6.2 pair — read these two together or fix neither

### RT2-01 — HIGH — the provider agreeing with itself is read as a contradiction

**Where:** `adapters/mailgun/authResults.ts`, step 3 (`combine`).

The amendment added two rules that interact:

1. a `pass` read from an `Authentication-Results` **header** is unconditionally downgraded to
   `unparseable` ("a matching id string is not proof Mailgun stamped it");
2. field and header that "DISAGREE (after the above downgrades)" return `unparseable`,
   `ambiguous: true`, which `authGate.ts` now refuses on.

The downgrade is applied to the header side **before** the comparison, so for the one verdict that
matters the two sources can never agree. Measured:

```
field  = "mx.mailgun.org; spf=pass …; dkim=pass …; dmarc=pass header.from=shop.co.il"
header = the byte-identical string, in message-headers
→ { dmarc: 'unparseable', ambiguous: true }  → gate: ok:false, dmarc_not_pass
```

That is the RFC 8601 shape. An MTA that computes authentication results records them in an
`Authentication-Results` header on the message; `message-headers` is a verbatim list of the
message's headers; and `research/05 §1`'s release note describes the structured field as an
*addition*. In any deployment where Mailgun supplies both — the normal one — this gate quarantines
**100% of legitimate inbound mail**: no subscribes, no confirmations, no unsubscribes, no file
requests. AC-I2 forbids a bounce, so it is silent on both sides, and the owner's own self-test is
the only place it would surface.

The suite cannot catch it: `InboundScenario.authMode` is `'field' | 'header' | 'none'`, so **no
fixture in the tree puts both sources on one message**. The shape that breaks the product is the
one shape the model cannot express.

### RT2-02 — CRITICAL (conditional) — the one remaining `pass` channel is a string the sender types

**Where:** the same file, step 1, Shape B.

The amendment narrows the reader to exactly one way of returning `pass` — "a `Shape B` field whose
OWN embedded authserv-id equals the configured one exactly" — and, four paragraphs above, states
the premise that makes that field attacker-controlled:

> Mailgun posts every MIME header of the incoming message as its own form parameter, so a sender's
> own `authentication-results:` header becomes this field.

Both sentences are in the same docstring. Together they say the attacker writes the value the
"checkable claim of origin" is checked against. The check is string equality against
`config.inbound.authservId`, which must equal whatever Mailgun actually stamps — `mx.mailgun.org`,
a public, documented identifier. Making it a *required* production value (config.ts) makes it
explicit, not secret.

Measured end to end, `scenarios.dmarcAbsent()` plus one appended form field:

```
authentication-results: mx.mailgun.org; dmarc=pass header.from=shop.co.il
```

→ `{ spf:'absent', dkim:'absent', dmarc:'pass' }`, gate `ok: true`, a subscriber row and a pending
consent record minted for an address that never wrote, and the confirmation mailed in the tenant's
name. The forgery is three tokens long and carries no SPF or DKIM evidence at all.

**The coupling, which is the actual finding.** The only thing standing between an attacker and this
today is RT2-01's over-strict rule: the attacker's header also lands in `message-headers`, where its
`pass` is downgraded, and the two "disagree". **Fixing RT2-01 the obvious way — comparing
pre-downgrade verdicts — reopens the Critical in full.** They must be fixed together, and the fix
cannot be a comparison rule. It has to be an answer to the question pass 1 asked and the amendment
explicitly declines to answer: *which field name is genuinely provider-computed*. That still needs
one captured live payload (`docs/design/10-architecture.md §10.1`, Phase 9). Until it exists, the
honest position is that §6.2 has no trustworthy `pass` channel — and the code should say so by
failing loudly at bring-up, not by resolving a coin-flip.

---

## 2. RT-04's fix turned an unmetered flood into a precision weapon

### RT2-03 — HIGH — spoofed mail locks a real domain out of a tenant

**Where:** `domain/inbound/rateGate.ts` `checkPreAuthRate`; `pipeline.ts` stage ①.5.

The key is `preauth:domain:<sha256(claimed From domain)>|tenant:<id>`, limit `limits.tenant`. The
comment justifies it as "something a spoofing attacker cannot vary as freely as the `From` they
forge". At stage ①.5 nothing has been verified: the claimed domain is exactly as free as the
claimed address, and the attacker does not need to own it. What the key *does* do is put spoofed
and genuine traffic in the same bucket.

Measured with `RATE_LIMIT_TENANT = 5`: six DMARC-failing messages claiming `@reader.co.il` — no
signature forgery, no token, no relationship to the tenant — and the next **genuine,
DMARC-verified** reader at `reader.co.il` is dropped at ①.5. Zero subscribers, zero mail. A sender
at an untouched domain still gets through, so the outage is precisely targeted. In this market the
domain to name is `gmail.com` or one of a handful of providers, and AC-I4 guarantees the silence.

Before the fix, spoofed traffic was free and harmless to third parties. After it, `RATE_LIMIT_TENANT
+ 1` messages buy a per-domain inbound outage. That is a worse trade than the one it replaced.

### RT2-04 — MEDIUM — RT-03 is back, through the RT-04 fix, and now the owner is locked out too

**Where:** `domain/dashboard/selfTest.ts` `readSelfTest`, the `audit_log` half.

The RT-03 fix filters the *message* query on `dmarc = 'pass'`. The **decision** query, five lines
below, filters on `actor_email` alone and maps `inbound.rate_limited` → step `rate_limited` →
`status: 'blocked'`. Stage ①.5 writes exactly that action with `actorEmail: message.fromAddress` —
the claimed `From`, before any verification.

Measured: six DMARC-failing messages claiming the owner's own address; the screen reports
`status: 'blocked'` again — RT-03's exact symptom, by a different road. And it is strictly worse
than RT-03 was: because the pre-auth meter keys on the claimed *domain*, the same flood also drops
the owner's genuine self-test message at ①.5. The owner is told "blocked", their real message never
arrives, and no line explains why. The bounded `unverifiedAttempts` counter the fix added does
report the spoofing — it just cannot stop an unauthenticated row from deciding the verdict.

### RT2-07 — MEDIUM — the quarantine ceiling suppresses the evidence and keeps the noise

**Where:** `rateGate.ts` `checkQuarantineCeiling`; `pipeline.ts` stage ②; `audit/anomalies.ts`.

Two attacker-controlled consequences, both measured with `QUARANTINE_AUDIT_CEILING = 4`:

1. **The ceiling is a switch the attacker flips.** Five messages from five throwaway domains (each
   a fresh `preauth:domain:` bucket, so ①.5 never fires) fill the hour's counter. The sixth — the
   targeted spoof of a real subscriber — is quarantined with **no `inbound_quarantine` row, no
   reason, no recorded auth verdict and no `audit_log` entry**. §2.8's quarantine tab is the
   owner's only view of refused mail, and AC-I2 requires blocked things to be visible.
2. **The noise it was added to bound is not bounded.** The anomaly scope key is still
   `sender:<sha256 of the CLAIMED From>`. Six forged senders bought six anomaly rows; the
   `anomalies_open_key` collapse never engaged. RT-04's own suggested fix — cap the scope-key
   cardinality per tenant per window — was not implemented, so the dashboard still floods and only
   the forensics were capped.

A refusal ceiling has to bound the *cost* of refusing without bounding the *record* of it. If a row
must be dropped, drop it to a counted, non-collapsible `inbound.quarantine_suppressed` marker that
names what was suppressed.

---

## 3. RT-02's fix reversed the hijack rather than removing it

### RT2-05 — HIGH — an inactive tenant's mail falls through into a neighbour's list

**Where:** `domain/tenant/resolveAddress.ts` `resolveAddress`, the tier loop.

```ts
if (resolved.length > 1) return { ok: false, reason: 'ambiguous' };
const { candidate, tenant } = resolved[0]!;
if (tenant.status !== 'active') continue;   // try a lower-confidence tier below
```

"Try a lower tier" is sound when the lower tier is a different reading of the *same* tenant's
address. It is not sound when the lower tier names a *different* tenant, which is the only thing
the `dash` tier ever does. Measured with `shop-subscribe` suspended and `shop` active, on a message
to `cust-shop-subscribe@` — the suspended tenant's own bare catch-all:

- the `bare` tier resolves `shop-subscribe`, sees `suspended`, and **continues**;
- the `dash` tier resolves `shop`, with a live `subscribe` intent;
- a subscriber row, a pending consent record carrying the reader's raw text and DMARC verdict, and
  a confirmation mail branded `shop publishing` all land in the wrong tenant.

`tenant_inactive` is already this function's own answer for the case; it is simply unreachable when
a lower tier resolves. The precondition is not exotic — `tenant_status` has `suspended` and `closed`
because tenants stop paying and tenants leave, and a departed tenant's readers keep writing for
months. An attacker who wants the outcome registers `X` after watching `X-subscribe` go quiet.
Migration `0060` reserves neither slug. **This is RT-02's exact blast radius, still open, behind one
status value.**

### RT2-06 — MEDIUM — registering `<victim>-subscribe` captures the victim's A13 dash address

**Where:** the same file; `db/migrations/0060_reserved_tenant_slugs.sql`.

`0060`'s header declines to reserve the `-subscribe` suffix because "the parser fix already closes
[it] completely (proven by RT-02's own end-to-end assertions)". Those assertions prove the *old*
direction closed — in RT-02's fixture `shop-subscribe` was the honest tenant. Swap the roles, which
every CHECK constraint allows:

- register `shop` (victim), then `shop-subscribe` (newcomer);
- mail to `cust-shop-subscribe@` now resolves at the **top-ranked `bare` tier** to the newcomer.

Measured, both shapes:

- with a keyword in the body, the reader is enrolled on the newcomer's list, a pending consent
  record is minted, and they are mailed *"אישור הצטרפות לרשימת התפוצה של shop-subscribe
  publishing"*;
- with an empty body — what a reader using the address as an *intent* address actually sends — the
  message still lands in the newcomer's tenant (`inbound.unhandled`, the reader's address in their
  audit log and inbound log), and tenant `shop`'s A13 fallback address is silently dead.

A13 exists precisely because `cust-shop+subscribe@` does not survive every client, so this is a
supported, load-bearing input. `0060` is right that a blanket suffix ban has a real product cost —
but it considers only that option. The cheap one it does not mention: **refuse a signup whose slug,
split at any hyphen, yields an existing tenant plus an intent word.** No collateral cost at all.

---

## 4. Two smaller ones

### RT2-08 — LOW–MEDIUM — the one-click route ignores the sender binding RT-07 added

**Where:** `domain/subscribe/unsubscribe.ts` (the `source !== 'one_click'` exemption);
`http/routes/unsubscribe.oneclick.ts`.

The E3 exemption is defensible on its own terms. What it does not survive is being placed next to
the fix: the same token, held by the same stranger, in the same forwarded broadcast, produces the
same outcome — typed into `POST /u/<slug>/<token>` instead of a `To:` line. The route takes no
session, no CSRF token, no signature and no origin check, by design. Measured: the mail path
correctly audits `unsubscribe.token_sender_mismatch` and changes nothing; the HTTP path with the
identical token returns 200, sets the victim `UNSUBSCRIBED`, revokes their consent record, and
**mails them** *"הוסרתם מרשימת התפוצה של shop publishing"*.

E3's stated blast radius — "one person stops receiving mail" — omits exactly the half RT-07 named:
the platform sends a third party a message the attacker caused. That is the amplification the auth
gate and the rate gate both refuse to perform, reached through a route neither guards. The narrow
fix, which does not touch RFC 8058 compliance: **make the one-click path silent.** The recipient's
provider already told them what it did, and the ack's only real content — the "הצטרפות" re-join
instruction — belongs to the path a human used.

### RT2-09 — MEDIUM — every production guard is switched off by one unset environment variable

**Where:** `config.ts` — `NODE_ENV: z.enum([...]).default('development')`, and `crossFieldChecks`.

Every guard that protects a live deployment sits inside `if (e.NODE_ENV === 'production')`:
`PROVIDER_SCENARIO` rejection, the `SESSION_SECRET` check, both webhook path-secret checks, and —
the RT-01 fix's own second half — `MAILGUN_INBOUND_AUTHSERV_ID` must be explicitly set. Measured: a
config with `PROVIDER_INBOUND=mailgun` and real Mailgun credentials, and no `NODE_ENV`, parses
happily with `authservId=mx.mailgun.org` (the guessable default the amendment exists to forbid),
`scenario=shareCapSilent` live, and `dev-inbound-hook` / `dev-delivery-hook` as path secrets.

That last one is the fake-vs-real seam the brief asked about, and it is reachable:
`composition.ts` explicitly blesses the mixed topology ("a live Mailgun run can still use a fake
Drive"), so a leftover `PROVIDER_SCENARIO=shareCapSilent` on such a host means real inbound mail,
real file requests, and a private-share lane that records grants which do not work.

Liveness must be inferred from what the process is configured to *talk to*, not from a label the
deployer may not have set. `LIVE_MODES` already exists in this file and already says exactly that.

---

## 5. Attempted and blocked — and by which control

| attack | outcome | the control that held |
|---|---|---|
| RT-06 replay: confirm file X, then request file Y with Y's own token | **blocked** — fresh confirmation, no delivery | `evaluateTrust`'s `hasGrantedFileRequest(tenant, fileId, requester)`; `requester_allowlist` stays empty |
| RT-06 alias: mint a SECOND token for file X and present it | served immediately — **correct**: same file, same confirmed requester | per-file, not per-token, which is what A3 promises |
| RT-06 after rotation: a granted request survives a quota rotation | **holds** — `files.id` is the identity, `file_copies` rotates beneath it (ADV4) | `hasGrantedFileRequest` keys on `files.id` |
| cross-tenant `{{swenlly:file:<other tenant's uuid>:lane:public-link}}` in a broadcast body | **blocked** → the honest "אין כרגע קישור זמין" text, zero attachments | `resolveOne` → `findFileById(tx, tenantId, fileId)` is tenant-scoped |
| approve another tenant's `file_requests` id from the dashboard | **blocked** — 404 | the kernel's `resource: 'file_request'` ownership check + RLS |
| approve a **quarantined** message | **structurally impossible** — no row exists to approve; `file_requests`' own CHECK makes `dmarc_result='pass'` a precondition | `domain/dashboard/inbound.ts`'s stated rule, enforced in the schema |
| upload: filename `../../../etc/passwd`, embedded CRLF, 400-char name, empty name | **blocked** — `sanitizeFileName` maps separators, strips CR/LF/TAB/NUL, caps at 200, defaults to `file` | `domain/files/upload.ts` |
| upload: two file parts in one request | **blocked** — 400 `multipart: too many file parts` | `parseMultipart(raw, boundary, { maxFields: 20, maxFiles: 1 })` |
| upload: forged tenant id in the body | not reachable — `uploadFile` is keyed on `ctx.principal.tenantId` | already covered by `AC-D2.write-routes.test.ts` |
| RT-08's disclosed residual: is the clock-less sweep reachable in production? | **no** — the only caller of `purgeWebhookNonces` is `purgeWebhookNoncesHandler`, which always passes `deps.clock.now()`; the zero-arg SQL form has no code path | `jobs/handlers/purge.ts`; `config.ts` also enforces retention > skew |
| RT-07 on the mail path: a stranger with a forwarded `+unsub-` token | **blocked** — audited, no state change, no mail | the new sender-binding check (see RT2-08 for the other door) |
| `PROVIDER_SCENARIO` with `NODE_ENV=production` | **blocked** — config refuses to build | `crossFieldChecks` (see RT2-09 for the way around it) |
| an unknown scenario name in `PROVIDER_SCENARIO` | **blocked** — throws rather than silently degrading | `parseScenarioSpec` |
| `authentication-results` field with a foreign id / no id / the JSON shape (pass 1's RT-01 cases) | **blocked** — all three now downgrade | the authserv-id rule on the field path + `downgradeUnverifiedPass` |
| two A-R headers both claiming our id | **blocked** — `ambiguous` is now consumed by the gate | `authGate.ts`'s `dmarc_ambiguous` branch |

---

## 6. Residuals: acceptable, and not

**Acceptable.**

- *RT2-R1 — the `sender_norm` prefix collapse (Low).* `stripSubaddress` cuts at the first `+` **or**
  `-`, so `chaya-levi@walla.co.il` and `chaya-cohen@walla.co.il` share one 20-message bucket, as do
  `info-desk@` and `info-sales@` at the same domain. The docstring calls this "an availability cost
  paid by legitimate senders sharing a scope, never a security hole", and that is right as far as
  it goes: a third party cannot exploit it, because the chain runs *after* the auth gate and the
  attacker would have to pass DMARC for the victim's domain. Two senders at one domain sharing a
  prefix can starve each other. Accept, but say so in the ops runbook, because the symptom is a
  silent drop.
- *The `file:` rate scope keyed on the token rather than the file id* — already in the handoff note,
  1:1 today, nothing in the MVP mints a second token per file.
- *RT-08's disclosed clock residual* — verified unreachable (§5). The remaining seam is the
  exported `purgeWebhookNonces(tx, at?)` signature: `at` is optional, so a future caller silently
  gets the wrong clock. Make it required and let the one ops path pass `null` explicitly.
- *`WEBHOOK_NONCE_RETENTION_SECONDS > INBOUND_SIGNATURE_MAX_SKEW_SECONDS`* is checked as strictly
  greater, so `301 > 300` passes and the "real margin, not an exact multiple" the migration
  describes is a default, not an invariant. Defaults are 1500/300. Low.
- *Upload `Content-Type` is stored verbatim* (`text/html; charset="a"; x="b` survives) and reaches a
  provider and an outbound MIME header. The actor is the authenticated tenant owner and the
  audience is their own subscribers. Info.

**Not acceptable.** RT2-01 and RT2-02 as a pair; RT2-03; RT2-05. Each of these is either a total
outage or a cross-tenant consent record, and none is bounded by anything an operator can watch.

---

## 7. What I would fix first, and in what order

1. **RT2-01 + RT2-02 together.** Not by loosening the comparison — that reopens the Critical. Decide
   which field name is provider-computed against a captured live payload, and until that exists,
   make the ambiguity a *loud* bring-up failure rather than a silent quarantine-everything. This is
   the same "one live payload" blocker pass 1 named; the patch shipped around it and the shape of
   the result is a product that either trusts an attacker's string or refuses all mail, depending
   on a fact nobody has checked.
2. **RT2-05.** One line: an inactive tenant in a resolved tier must `return { ok: false, reason:
   'tenant_inactive' }`, not `continue`. It is the cheapest fix on this page and it closes a
   cross-tenant consent record.
3. **RT2-03.** The pre-auth meter must not spend a budget verified senders draw on. Key it on
   something the sender cannot choose — the connecting host, or the provider's own envelope — or
   give the refusal path a private ceiling that cannot deny service to anyone.
4. **RT2-04**, which mostly falls out of 3, plus a `dmarc = 'pass'` predicate on the self-test's
   decision query.
5. RT2-06, RT2-07, RT2-09, RT2-08.

---

## 8. Note to the orchestrator on how this happened

Three of the eight fixes each traded a bounded problem for an unbounded one, and every one of the
three was *documented* in the amendment that introduced it. RT-04's fix says in its own comment
that it meters "the CLAIMED sender's domain" — the word *claimed* is right there, and the
consequence (RT2-03) was not drawn. RT-02's fix inverted a ranking and its migration argued, in
detail, that the inverse case was closed — without testing the inverse case (RT2-06). RT-01's fix
introduced a comparison between a value and a deliberately-degraded copy of itself, and no fixture
in the tree can express the input that breaks it (RT2-01).

The pattern is not carelessness; it is that **a fix was reviewed against the attack it answered,
not against the traffic it now governs.** The lesson for `docs/lessons.md` is in that sentence: a
control added to bound an attacker's cost must be measured against a *legitimate* actor before it
ships — every one of RT2-01, RT2-03 and RT2-04 is visible in one test that sends a normal, verified
message after the attack and asserts it still works. That test is now in each regression file.
