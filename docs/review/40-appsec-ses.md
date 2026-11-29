# AppSec Review: Amazon SES Outbound Provider (FD-3) — Swenlly System 1

**Reviewer:** appsec-engineer · **Date:** 2026-11-29 · **Branch:** `appsec/ses` on `1d53f71`
**Scope:** `d743516..13a8e2b` (R20-1..14): `adapters/ses/sns.ts`, `adapters/ses/outbound.ts`,
`http/routes/webhooks.delivery.ts`, the `text/plain` parser in `http/server.ts`, config and
composition, `lib/aws.ts`, the operator CLIs, logging. Method: static review of the merged code plus
live probes run with `tsx` (URL allowlist edge cases, MIME header injection, SDK endpoint
resolution against a local HTTP listener). No database was needed, so no `swenlly_tmpl_as` template
was created and there is nothing to drop.

## Verdict

**Green-light to ship the SNS verifier, the `SubscribeURL` fetch and the provider-routed route as
built: I could not break in through any of the three areas the engineer asked about.** Signature
verification, the topic pin, the host allowlist, the redirect refusal, the header-injection surface
and the new `text/plain` parser all held under attack.

**Two Medium findings are must-fix before `PROVIDER_OUTBOUND=ses` is set on any shared deployment**,
because each lets someone who is not an operator change platform-wide or cross-tenant state:

- AS-01: a tenant-chosen subscriber address can halt sending for every tenant.
- AS-02: the SES event authenticity chain ends at an AWS topic policy nobody has been told to write,
  and the code then widens a forged event's reach by resolving unknown message ids by address.

Three Lows are fix-when-convenient. 5 findings, 14 regression assertions: 13 fail today, 1 is a
passing control.

## Findings

| ID | Severity | Title |
|---|---|---|
| AS-01 | Medium | A subscriber address containing the platform mail domain halts the whole platform |
| AS-02 | Medium | Unknown `providerMessageId` falls back to address resolution; topic publish policy is unspecified |
| AS-03 | Low | SDK still reads `AWS_ENDPOINT_URL*` from the environment; the "never consulted" claim is false |
| AS-04 | Low (latent) | Log redaction has no AWS credential field names |
| AS-05 | Low | `SigningCertURL` may carry a query/fragment: unauthenticated fetch amplification and cache eviction |

### AS-01 (Medium) — recipient address halts every tenant's sending

**Evidence:** `adapters/ses/outbound.ts:159-167`. `MessageRejected` is mapped to
`ProviderSuspendedError` when `failed.includes(fromDomain)`, where `failed` is the identity list in
SES's text "The following identities failed the check in region X: <list>". That list names the
RECIPIENT whenever the recipient must be verified (the sandbox, which is where the go-live starts).
`sendBroadcast.ts:222-230` turns `ProviderSuspendedError` into `recordProviderHalt` plus
`holdUntil`, and the gate stops broadcasts for every tenant until an operator runs
`tenant-settings.ts --clear-provider-halt`.

**Attack:** a tenant (or anyone who can get an address onto a list: the public subscribe form)
adds `mg.swenlly.com@example.org` or `anyone@mg.swenlly.com` as a subscriber and sends a broadcast.
In the sandbox SES answers `MessageRejected ... failed the check ...: mg.swenlly.com@example.org`;
`includes('mg.swenlly.com')` is true; the platform halts and the operator is paged. Repeatable
every 15 minutes after each clear. Production access narrows the trigger (SES stops requiring
verified recipients) but does not remove the substring logic, and other `MessageRejected` texts that
echo the recipient reach the same branch if they contain the identities phrase.

**Fix:** compare against the parsed list as a set of whole identities: split on `,`/whitespace,
lower-case, and halt only when an element EQUALS `fromAddress` or EQUALS `fromDomain`. Better, also
require that the recipient (`Destination.ToAddresses[0]`) is not on the list before treating it as a
sender fault, and reject subscriber addresses on `PLATFORM_MAIL_DOMAIN` at subscribe/import.
**Regression:** `regressions/as/AS-01.recipient-address-halts-whole-platform.test.ts` (3 fail, 1
control passes).

### AS-02 (Medium) — forged-but-signed event reaches any address we ever mailed

**Evidence:** `domain/deliveryevents/events.ts:56-86`. The module header says the address fallback
applies to "an event with no message id". The code falls through to it whenever the id lookup
returns no row, including when the event names an id. `adapters/ses/sns.ts:204-232` always supplies
`mail.messageId` for SES, so for SES the fallback is never needed by a genuine event and is only
reached by a foreign or invented one (the one legitimate case, a webhook racing `recordSend`, is
better handled by retrying the job).

**Why it matters now:** SNS signature verification proves "AWS SNS signed this for our topic", not
"SES sent this". Anyone allowed to `sns:Publish` on the topic can mint a validly signed Notification.
`docs/30-runbook.md` §2b and the design memo never require a topic access policy limiting `Publish`
to `ses.amazonaws.com` with `aws:SourceAccount`/`aws:SourceArn` conditions, and the AWS console's
default "Everybody" template for a topic is exactly the permissive shape. Attack: publish a
Complaint or permanent Bounce with `mail.messageId` = `x` and recipient = a known subscriber; the
fallback resolves it to the single tenant that mailed that address and suppresses it (consent state,
and it feeds the tenant breaker's 0.08% complaint rate, so a handful of forged complaints pause a
victim tenant's outbound).

**Fix:** (1) in code, when `providerMessageId` is present and unmatched, return `unmatched`
(raise the existing anomaly) and never fall back to address; for SES also treat a missing id as
unmatched. (2) in the runbook, add the topic policy as a founder step with the exact condition
block, and add a boot or go-live check that reads the topic attributes if the IAM policy ever
permits `sns:GetTopicAttributes`. **Regression:**
`regressions/as/AS-02.unmatched-message-id-falls-back-to-address.test.ts` (1 fail; a stub `Tx`
stands in for SQL, the control flow is under test).

### AS-03 (Low) — endpoint override via ambient environment

**Evidence:** `adapters/ses/outbound.ts:69-76` and `config.ts` comment on `AWS_ACCESS_KEY_ID`
("the SDK's own environment/profile chain is never consulted"). Probe: with
`AWS_ENDPOINT_URL=http://127.0.0.1:<port>` (and separately `AWS_ENDPOINT_URL_SESV2`) a
`GetConfigurationSet` call arrived at the local listener carrying `Authorization: AWS4-HMAC-SHA256
Credential=AKIA...`. Credentials and region are explicit, endpoint resolution is not.

**Impact:** requires control of the process environment or a shared config file, which is already
close to total; but it is a silent exfiltration path for raw MIME (recipients, attachments) and the
access key id over plain http, and the documentation claims the opposite. `config.ts` being the
only env reader is the intended control and it does not cover the SDK's own reads.

**Fix:** pass `endpoint: \`https://email.${region}.amazonaws.com\`` explicitly (and
`useFipsEndpoint: false`, `useDualstackEndpoint: false`), and correct the comment. **Regression:**
`AS-03.sdk-endpoint-override-from-environment.test.ts` (2 fail).

### AS-04 (Low, latent) — redaction list lacks AWS credential keys

**Evidence:** `lib/logger.ts:39-47`. `awsSecretAccessKey`, `awsAccessKeyId`, `secretAccessKey`,
`accessKeyId`, `sessionToken` are not listed (`secret` matches only the exact key `secret`). Nothing
logs them today (boot logs only `providers` and `lanes`; no AWS or SNS payload is logged anywhere;
`mapSesError` keeps AWS error bodies out of messages). Same shape as lesson R18-5.
**Fix:** add the five names to `REDACTED_FIELDS`. **Regression:**
`AS-04.aws-credential-fields-not-redacted.test.ts` (5 fail).

### AS-05 (Low) — `SigningCertURL` query string

**Evidence:** `adapters/ses/sns.ts:44-54` checks scheme, userinfo, port, host and a `.pem` suffix on
`pathname`, but not `search`/`hash`; `certKey` caches by the raw string (`:131`, `:148`) and the
cache is FIFO with 8 slots. Probe: `…/x.pem?a=1` and `…/x.pem#f` are accepted. The cert is fetched
before the signature is checked, so a caller holding the path secret and the (non-secret) topic ARN
can make the server issue one AWS fetch per request with a junk signature, and ten variants of the
real cert URL evict the genuine cache entry. Real SNS cert URLs have no query. The validated string
is also the one fetched, not `u.href`.
**Fix:** require `u.search === '' && u.hash === ''`, fetch `u.href`, and optionally require the
path to match `^/SimpleNotificationService-[0-9a-f]+\.pem$`; coalesce concurrent fetches per URL.
**Regression:** `AS-05.cert-url-query-string-defeats-cache-and-pin.test.ts` (2 fail).

### Observations (not findings)

- **SignatureVersion 1 (SHA1) accepted** (`sns.ts:168`). Exploiting SHA1 needs the ability to get
  chosen content signed by AWS, i.e. publish rights, which already defeats the control (AS-02).
  Keep the runbook step "set the topic's SignatureVersion to 2", and consider refusing 1 once S5
  shows what the topic signs.
- **No Timestamp window and no verify-time MessageId dedupe.** A replayed old Notification is
  harmless: `providerEventId` is `MessageId:recipient`, `delivery_events` has a unique
  `(provider, provider_event_id)` and the table is not swept. If a retention sweep is ever added to
  `delivery_events`, add a Timestamp freshness bound at the same time.
- **Cert fetch failure is a quiet 503** (`webhooks.delivery.ts:88-91`, no anomaly). SNS's HTTPS
  retry policy is finite, so a sustained AWS cert-host failure silently drops complaints. This is a
  reliability gap rather than a break-in; a count-based anomaly after N consecutive `unavailable`
  results fits the "fail-safe must not be fail-silent" lesson.
- **`SES_MAX_SEND_RATE` is per process** (`outbound.ts:282-289`): a web+worker pair, or two
  workers, send at N times the configured rate. The `Throttling` mapping is the backstop. No
  security impact.
- **`fetchBounded` reads the full body before applying its 64 KB cap** (`outbound.ts:369-370`);
  the host is the allowlisted AWS host, so low value.
- **Attachment `contentType` with CR/LF** is stripped by the composer to a concatenated, malformed
  type (`application/pdfBcc: e@x.com;`), not an injected header. Validate it against a media-type
  regex where uploads are accepted.
- **Design memo says IAM `ses:SendRawEmail`; the runbook says `ses:SendEmail`.** The SESv2
  `SendEmail` call needs `ses:SendEmail`, so the runbook is right; fix the memo so nobody grants
  the wrong action.
- **Pre-auth body size:** Fastify buffers up to `maxBodyBytes` (30 MB) before the path-secret
  check runs, on every webhook. Shared with the Mailgun route, unchanged by this work.

## Held (each control attacked, and what made it hold)

| Control | Attack tried | Why it holds |
|---|---|---|
| Canonical string, v1/v2 (`sns.ts:94-101`) | Wrong field order, `Subject` handling, tampered Message/Timestamp/Signature, version swap | `ses-sns.test.ts` "MADE TO FAIL" cases; a mismatch fails closed. Version label is unsigned but a v2 signature does not verify under SHA1 |
| TopicArn pin (`sns.ts:157`) | Foreign topic with a genuine AWS signature; case/whitespace variants | Exact `!==` on the string before any fetch; `parseSnsTopicArn` is anchored and `config.ts` requires region equality |
| SigningCertURL host (`sns.ts:44-54`) | Probed 13 shapes: `.amazonaws.com.evil`, `@evil` both orders, trailing dot, `[::1]`, `%00`, upper-case `.PEM`, uppercase host, full-width host, `/../` | Parsed with WHATWG `URL`, compared `hostname` exactly; trailing dot, `%00`, `.PEM` and IPv6 return false. Host-normalising variants still resolve to the SNS host; only the query/fragment gap is AS-05 |
| Cert cache poisoning (`sns.ts:130-150`) | A first bad cert, a non-cert 200, an expired cert | Nothing is cached unless the PEM parses and (for X.509) is inside its validity window on the injected clock; failures return `malformed`/`unavailable` |
| Key confusion (cert for another service) | Another AWS service's cert | Fetched only from `sns.<region>`; the TopicArn pin means a message for our topic is the only thing a SNS key can authenticate |
| `SubscribeURL` (`sns.ts:175-187`) | Off-host URL in a signed confirmation, foreign-topic confirmation, `UnsubscribeConfirmation` | Re-checked host/scheme after verification, `redirect: 'error'`, 5 s timeout, response discarded; `UnsubscribeConfirmation` is acknowledged and never fetched; an attacker cannot make SNS emit a confirmation with a URL of their choosing (needs a forged signature). DNS rebinding of an allowlisted hostname: out of scope |
| Route secret and provider enum (`webhooks.delivery.ts:53-75`) | Timing, prototype keys (`__proto__`, `constructor`), unknown provider | `timingSafeEqual` after a length check; `Object.hasOwn`; wrong secret and unknown provider are the same 404 and unknown provider is only reachable with the secret; production refuses the default secret (`config.ts:921`) |
| 401/503 leakage | Distinguish "configured" from "not" without the secret | Every response before the secret check is 404; after it, 401 vs 503 reveals only cert-host reachability to a holder of the secret |
| Brevo path while SES is active (R20-4) | Brevo-shaped complaint | Needs `x-brevo-token` equal to `BREVO_WEBHOOK_TOKEN` (`timingSafeEqual`, `not_configured` when absent); the Brevo adapter is registered only if its token is present, so retiring the credential retires the entrance |
| Event attribution | Forge an event for a victim address with a real `MessageId` | `resolveAttribution` scopes by `provider`, and `applyDeliveryEvent` acts on the address WE sent to, recording the provider's claimed address only as data. (The fallback hole is AS-02) |
| Forged Reject halting the platform | Reject with a suspension-like `reason` | `ProviderSuspendedError` is constructed only in `mapSesError` from SES API responses; `parseSesNotification` maps Reject to `blocked` and no webhook path reaches `recordProviderHalt` (grep: `sendBroadcast.ts` only). Note AS-01 is the other route to the same halt |
| `text/plain` parser scope (`server.ts:142`) | Cross-site `enctype=text/plain` form against dashboard routes | Dashboard CSRF is the `X-Swenlly-CSRF` header (`kernel.ts:174-185`), which a form cannot set, regardless of content type; `*`, urlencoded and multipart were already Buffer parsers, so `text/plain` widens nothing |
| JSON depth / size | Deeply nested envelope and inner `Message` | Both `JSON.parse` calls are in try/catch; outer body capped by `bodyLimit` |
| MIME header injection (`outbound.ts:98-124`) | CR/LF in subject, display name, filename, reply-to, custom header value and content type; reserved or malformed header names | Probe: no `Bcc:` header appears in any case (subject/header values folded to spaces, display name and filename RFC 2047/2231 encoded); `HEADER_NAME` regex and `RESERVED_HEADERS` refuse names |
| `FromEmailAddress` (`outbound.ts:298-302`) | `a@evil.com@platform`, quoted local parts, trailing newline | Domain compared exactly after `split('@')[1]`; every odd shape yields a different domain and is refused |
| `List-Unsubscribe` construction | Tenant slug in the address | Slug is constrained by `^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$` (`provision.ts:80`, migration 0002) |
| Config region/ARN (`config.ts`, `aws.ts`) | Unlisted region, ARN in another region, other partition | Region is allow-listed, ARN regex anchored to partition `aws`, cross-field region equality at boot. An incomplete allowlist fails closed |
| IAM as documented | Code calls vs policy | Code calls `SendEmail`, `GetConfigurationSet`, `GetConfigurationSetEventDestinations`; the runbook's policy matches exactly |
| Operator CLIs (`tenant-settings.ts`) | `--operator --resume-outbound x` flag swallowing, combining operations, `--database` with a live provider | Shared `flagValue` refuses a `--` value (usage error); operations are mutually exclusive and require `--operator` and `--reason`; both new paths come after `resolveDbTarget` and the N-6 live-provider refusal, and both write an audit row with the operator, reason and resolved target |
| Secrets in logs | SNS payload, certs, AWS error bodies | None are logged: `sns.ts` has no logger, `mapSesError` drops bodies, the route logs reasons and counts only |

## Not tested

- Live AWS or SNS: real signatures, real certificate chain and validity, real payload shapes, real
  `MessageRejected` text, the SDK's own retry/endpoint behaviour beyond the local-listener probe.
- DNS rebinding or TLS interception of the allowlisted SNS host (out of scope as instructed).
- Whether the production topic policy restricts `Publish` (AS-02 turns on it).
- Throughput limits and the multi-process pacing behaviour under real load.
- `npm audit` on the new `@aws-sdk/client-sesv2` and `nodemailer` dependencies (`npm install` printed
  an audit notice that I did not triage).
- The database-backed breaker/halt paths beyond reading them: no live DB probes were needed for
  the findings, so no template was created.

## Regressions

`docs/review/regressions/as/AS-01..05*.test.ts`. Run by copying into `apps/api/test/unit/` and
`npx tsx --test`. Proven today from that copy (then removed): **14 assertions, 13 fail, 1 passing
control** (AS-01 control).
