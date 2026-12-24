# Public API, version 1

For developers who connect another system (a shop, a CRM, a registration form) to an account. The owner's own version of this page, in
Hebrew, is in the product under Integrations. The machine-readable description is [`openapi-v1.json`](openapi-v1.json); the test
`apps/api/test/unit/api-v1-contract.test.ts` holds both files to the routes that really exist.

## What a key can and cannot do

A key **prepares; the owner commits**. No request sends or schedules a mailing, switches on an automation, approves anything, or
brings back a person who left. That is not a missing permission: there is no such route.

| Permission | What it allows |
|---|---|
| `read` | Read people, groups, fields, mailings and their numbers. Every key has it. |
| `subscribers` | Invite people, change names and own fields, unsubscribe, create groups, put people into groups. |
| `drafts` | Prepare a mailing as a draft. |

Only the account's owner can create a key, up to 10 at a time. The key is shown once and stored as a hash. It stops working at once when
it is revoked, when it expires, when the account is suspended, and when the person who made it is no longer an active owner.

## Requests

```
GET https://<your product address>/api/v1/account
Authorization: Bearer swk_...
```

- JSON in and out, UTF-8. A body is at most 256 KB. Times are ISO 8601 in UTC.
- A property that a request does not take is refused by name (`unknown_property`). Nothing is ignored in silence.
- Keep the key on your server. There is no CORS: a browser page cannot and should not call this API.
- New properties may be added to answers. A breaking change will be a new version.

### Paging

A list answers `{"data": [...], "next_cursor": "..."}`. Send `cursor=<next_cursor>` for the next page, until it is `null`. `limit` is 1 to 100, 50 if left out.

### Limits

- 120 requests a minute for each key. `X-RateLimit-Limit` and `X-RateLimit-Remaining` are on every answer; a 429 carries `Retry-After` in seconds.
- Confirmation mails: 100 a day for the whole account to begin with, shared with its sign-up forms. The number grows with people who confirm, up to 2,000
  a day. Past it the answer is 429 `invite_limit`. The owner is told by mail when it is nearly used up.
- When the people who are invited do not answer, object, bounce or complain, invitations by API stop: 409 `invites_paused`, until the owner switches them on again.
- One open invitation for each mailbox, however the address is spelled. Whoever left is refused under every spelling: `ruth+1@gmail.com` is `ruth@gmail.com`.
- 200 invitations an hour for the whole account, and the limits the product itself has on checking addresses that cannot be invited.
- The plan's number of people.

### Repeating a write safely

Send `Idempotency-Key: <your own unique value>` on a write. If the answer got lost, repeat the request with the same value: it happens once, and
you get the first answer again with `Idempotency-Replayed: true`. Values are kept for 24 hours, for each key. Refusals are not kept, so the same
value works after you fix the cause. The same value with a different body is `idempotency_mismatch`.

## Routes

| Route | Permission |
|---|---|
| `GET /api/v1/account` | `read` |
| `GET /api/v1/subscribers` | `read` |
| `POST /api/v1/subscribers` | `subscribers` |
| `GET /api/v1/subscribers/:id` | `read` |
| `PATCH /api/v1/subscribers/:id` | `subscribers` |
| `POST /api/v1/subscribers/:id/unsubscribe` | `subscribers` |
| `GET /api/v1/groups` | `read` |
| `POST /api/v1/groups` | `subscribers` |
| `POST /api/v1/groups/:id/people` | `subscribers` |
| `GET /api/v1/fields` | `read` |
| `GET /api/v1/mailings` | `read` |
| `POST /api/v1/mailings` | `drafts` |
| `GET /api/v1/mailings/:id` | `read` |

### Inviting a person

```
POST /api/v1/subscribers
{"email": "ruth@example.com", "name": "Ruth", "consent": {"attest": true, "basis": "event_signup"}}
```

`consent` says where the address came from: `paper_form`, `existing_customers`, `event_signup`, or `other` with a `note`. It is kept as a record.

The answer is `202 {"result": "invited", "email": "...", "status": "pending"}`. **The person gets a confirmation mail and joins only by answering
it.** There is no way round this, and no property for a person who "already agreed". They have no id until the confirmation mail is on its way;
find them later with `GET /subscribers?search=`, or be told by the webhook `subscriber.joined`.

- Already on the list: `200 {"result": "already_on_list", ...}`. Nothing is sent and nothing changes, `fields` and `group_id` included.
- Left the list, or the address stopped working: `409 left_the_list`. Only the person can come back.
- Cannot be invited for another reason: `409 not_invitable`, with no more detail.

### Groups

Only people who are already on the list can be put into a group. If the owner has switched on an automation for that group, its messages go
to the people you add. A group with `"automatic": true` is filled by a rule and cannot be changed by hand.

### Mailings

`POST /mailings` always makes a draft. The mark that the law requires for advertising is added to the subject, and the sender's details and the way to
unsubscribe are part of every mailing. The owner opens the draft, checks it and sends it.

`numbers` holds what is really known: sent, bounced, complained, and within a week of the mailing how many unsubscribed and how many asked for a file.
There is no number of opens or clicks. The product does not track readers. The messages of an automation are not listed here.

## Webhooks

The owner adds an `https` address in the product and chooses events. We `POST` JSON to it.

| Event | When |
|---|---|
| `subscriber.joined` | A person confirmed and is active. |
| `subscriber.unsubscribed` | A person left, or was removed by the owner. |
| `subscriber.bounced` | The address stopped working. |
| `subscriber.complained` | The person reported a mailing as spam. Once for each person. They also leave the list, so `subscriber.unsubscribed` comes too. |
| `mailing.finished` | A mailing finished going out. |

```
{"id": "...", "type": "subscriber.joined", "occurred_at": "2026-06-02T09:00:00.000Z", "test": false,
 "data": {"subscriber": {"id": "...", "email": "ruth@example.com", "name": "Ruth", "status": "active"}}}
```

`mailing.finished` carries `data.mailing`: `id`, `subject`, `numbers.sent`, `numbers.bounced`, `numbers.complained`. The person and the numbers are read at the
moment of sending, so a late retry shows the present state. A person who was deleted in between is not sent.

### Checking the signature

`X-Swenlly-Signature: t=<seconds>,v1=<hex>` where `v1` is HMAC-SHA256 of `<t>.<raw body>` with the secret shown when the address was added.

```js
const crypto = require('node:crypto');
function genuine(header, rawBody, secret) {
  const parts = header.split(',').map((p) => p.split('='));
  const t = parts.find(([k]) => k === 't')?.[1];
  if (!t || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const mine = Buffer.from(crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex'));
  return parts.some(([k, v]) => k === 'v1' && v.length === mine.length && crypto.timingSafeEqual(Buffer.from(v), mine));
}
```

After the owner makes a new secret, both sign for 24 hours, so there may be two `v1` values.

### Delivery

- Answer with any 2xx within 8 seconds. Do slow work afterwards. Redirects are not followed.
- Otherwise we try again after 1 and 5 minutes, 15 minutes, and 1, 3, 6 and 12 hours: 8 attempts. While an address is failing, newer events wait with it.
- After 8 failures in a row the address is paused and the owner is told by mail. **Events that happen while it is paused are not kept.** After switching it on again,
  read the list through the API to catch up.
- At most 4 calls to your account's addresses are open at once, and about 600 start in a minute. After a big change, such as removing thousands of people
  at once, the events arrive as a steady stream and the last of them later. `occurred_at` says when each thing happened.
- The same event can arrive twice, and events can arrive out of order. `id` (also `X-Swenlly-Delivery`) is the same on every attempt: keep it and ignore copies.
- Addresses must be public, over `https`, on port 443 or 8443. This is checked again at every connection.

## Errors

`{"error": "<code>", "message": "..."}`. Branch on `error`; its meaning does not change. `message` is for a log.

| Code | Status | Meaning |
|---|---|---|
| `key_missing` | 401 | Send the key as "Authorization: Bearer swk_...". |
| `key_invalid` | 401 | This key is not known. |
| `key_revoked` | 401 | This key was revoked. |
| `key_expired` | 401 | This key has expired. |
| `account_inactive` | 403 | The account is not active, or the person who made this key is no longer its owner. |
| `scope_missing` | 403 | This key does not have the permission this request needs. |
| `rate_limited` | 429 | Too many requests. Wait for Retry-After seconds. |
| `invalid_json` | 400 | The body must be a JSON object. |
| `unknown_property` | 400 | The body has a property this request does not take. |
| `invalid_parameter` | 400 | A parameter is missing or cannot be read. |
| `invalid_cursor` | 400 | This cursor cannot be read. Start again without one. |
| `not_found` | 404 | There is no such thing in this account. |
| `idempotency_key_invalid` | 400 | Idempotency-Key must be 1 to 100 visible ASCII characters. |
| `idempotency_mismatch` | 409 | This Idempotency-Key was already used for a different request. |
| `consent_required` | 400 | Say where this person's address came from: consent.attest must be true, with a basis. |
| `consent_note_required` | 400 | The basis "other" needs a note. |
| `invalid_email` | 400 | This is not an email address we can write to. |
| `not_invitable` | 409 | This address cannot be invited. |
| `invites_paused` | 409 | Invitations by API are paused, because of how the last ones were received. The owner was told, and can switch them on again. |
| `invite_limit` | 429 | The account has sent the confirmation mails it can send today. The number grows as people confirm. |
| `left_the_list` | 409 | This person left the list or their address stopped working. Only they can come back. |
| `account_not_ready` | 409 | The account cannot invite people yet. |
| `trial_review_pending` | 409 | The trial account is waiting for approval. |
| `plan_limit` | 409 | The plan has no room for more people. |
| `field_not_found` | 400 | There is no such field. |
| `field_value_invalid` | 400 | The value does not fit the kind of the field. |
| `name_invalid` | 400 | The name is missing, too long, or uses characters or words that are not allowed. |
| `name_taken` | 409 | There is already a group with this name. |
| `group_limit` | 409 | The account has the most groups it can have. |
| `group_not_editable` | 409 | People cannot be put into this group by hand: it is archived, not saved yet, or filled by a rule. |
| `unknown_subscribers` | 400 | One of the ids is not a subscriber of this account. |
| `subject_required` | 400 | A mailing needs a subject. |
| `content_required` | 400 | A mailing needs text. |
| `content_too_long` | 400 | The subject or the text is too long. |
| `server_error` | 500 | Something went wrong on our side. Try again. |
