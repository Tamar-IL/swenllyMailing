# Laiby server

People join by mailing an address, get one reply, and appear on the owner's screen at once. Campaigns are planned, sent and counted here. Node 22 runs the TypeScript directly; there is no build step.

## Try it on your computer

```bash
cd app && npm install && npm run build && cd ../server && npm install
npm run tenant -- "סטודיו אגוז" egoz owner@example.com
npm start
```

Open http://localhost:8787 and sign in with the owner's address. Without provider keys, mail (including the sign-in code) is printed in the terminal, not sent. Data is kept in `server/data`.

## Settings

Environment variables, or a `.env` file here (never committed). With `NODE_ENV=production` the server refuses to start when a setting not marked optional is missing or cannot work, and lists every problem. To put it on a server, see `deploy/README.md`.

| Name | Meaning |
|---|---|
| `DATABASE_URL` | PostgreSQL, `postgres://…`. The user must be allowed to create the role `laiby_app` on the first start |
| `MAILGUN_API_KEY`, `MAILGUN_REGION` | Optional. Let studios connect their own domain. Region `eu` (default) or `us` |
| `MAIL_DOMAIN` | The domain of all join addresses: `laiby.app` |
| `SUPPORT_EMAIL` | Optional. Where messages to support go. Without it: `support@<MAIL_DOMAIN>` |
| `PUBLIC_URL` | The address of the site: `https://laiby.app`. Pictures in mail are loaded from it |
| `MAILGUN_SIGNING_KEY` | Mailgun's HTTP webhook signing key |
| `BREVO_KEY` | Brevo API key, for sending |
| `BREVO_HOOK_TOKEN` | A long random word (24 characters or more) that Brevo sends back with delivery reports |
| `PROXIES` | How many proxies stand in front of the server, usually `1`. A wrong number lets one visitor use up everyone's sign-in tries |
| `SECRET_KEY` | 32 characters or more. Locks the secrets of authenticator apps in the database |
| `GOOGLE_CLIENT_ID` | Optional. Opens "Sign in with Google" and One Tap |
| `SENTRY_DSN` | Optional. Errors of the server and the screens, and one sign of life for all the jobs |
| `FOUNDER_EMAIL` | Optional. The one person who sees the corrections tool. Without it, nobody does |
| `RELEASE` | Optional. The version shown by `/health` and written on error reports |
| `PORT` | Default 8787 |

## Connecting the mail

Not yet tried with live accounts.

1. **Receiving (Mailgun):** point the domain's MX records to Mailgun. Create a route that matches every recipient at the domain and forwards to `<PUBLIC_URL>/hooks/mail/mime`. The address must end in `mime`, so that the raw message arrives and its signature can be checked.
2. **Sending (Brevo):** verify the same domain, with its SPF, DKIM and DMARC records. Add a webhook for delivered, soft and hard bounces, invalid addresses, blocked, errors and complaints to `<PUBLIC_URL>/hooks/brevo`, with bearer token `BREVO_HOOK_TOKEN`. Without the reports, sent mail stays "בדרך" on the screen.
3. Run **one** server process: live updates and the sign-in limit are kept in its memory. The mail queue itself is safe with several.

## People and permissions

- A person comes in with a mailed code or with Google. Only someone who is in a business, or was invited, gets a code. An invitation needs no secret link: holding the invited mailbox is the proof.
- Four roles, and a personal choice of abilities for each person. One table, `app/src/data/roles.ts`, serves the screens and the server. The server reads the role again on **every** request, and refuses what it does not know.
- Whoever manages, sends, imports or connects a domain needs a second step: a passkey, or an authenticator app. Nothing opens before it. Changes to the team and to the account's protection ask for it again after 30 minutes.
- A session ends after 12 quiet hours or after 7 days, and at once when a person is removed or signs out everywhere.
- `src/account.ts` is the person, `src/team.ts` the business's team, `src/second.ts` the codes, `src/google.ts` Google's token, `src/monitor.ts` the reports.

A browser test of all of it: `node scripts/e2e-team.cjs`.

## What happens to a mail

| Mail | Result |
|---|---|
| Verified, to a join address | On the list; the address's reply goes out |
| Sender or recipient cannot be verified, or older than two days | Held for the owner. No mail goes out |
| "הסרה" and similar, first line or subject | Removed, verified or not |
| From someone already on the list, or an answer from someone who left | Forwarded to the owner |
| Automatic mail, bounces, more than 5 a day from one sender | Ignored |

"Verified" means DMARC, checked here on the raw message. Outlook does not sign the recipient line, so its mail counts only within an hour and never brings back someone who left.

**Accepted risk:** a forged "הסרה" can remove a person. The other choice is to keep mailing someone who asked to stop. The record says when the sender was not verified.

## How a campaign is sent

1. The owner approves the mail; the content is checked and stored as it is. Drafts stay in the browser until then.
2. At its time, the recipients are written down, one row per person. That row is why nobody gets the same mail twice.
3. Mail goes out 25 at a time. Before each batch the calendar and each person's status are read again. At 14:00 before Shabbat or a festival the send stops, and goes on at 8:00 on the next open day.
4. A mail that could not start within an hour of its time returns to draft, and the owner is told by mail.

| Trouble | What happens |
|---|---|
| No answer from Brevo, or a crash | Tried again with the same key for 25 minutes. Brevo refuses a second copy with that key. After that it is counted as not delivered, unless a report says otherwise |
| Brevo is unreachable, too busy or out of credit | Everything waits and goes on by itself, for up to five days |
| Address refused | Counted as not delivered; the others go on |
| Hard bounce or complaint | The person is blocked |

Every mail ends with the unsubscribe line, which cannot be hidden or restyled. Decorative images are not sent; the owner's own pictures are made lighter, stored here and shown to whoever has their random address.

## Files

`campaigns.ts` planning, sending, counting · `render.ts` blocks to mail · `media.ts` pictures · `inbound.ts` receiving and joining · `people.ts` what the owner sees and does · `mail.ts` building, queue, Brevo · `http.ts` web, sign-in, live updates · `schema.sql` tables; PostgreSQL itself keeps studios apart

## Checks

```bash
npm run check
node scripts/e2e.cjs
node scripts/e2e-campaigns.cjs
```

`TEST_DATABASE_URL=postgres://…` runs the tests on a real PostgreSQL. **It empties that database.**

## Files by mail

`src/files.ts`. A file in a mail is attached to every copy (up to 7 MB together). The owner may choose a button instead, for those who want it.
Each file has an address, `<studio>+<code>@…`. The button opens a ready mail to it, and the file comes back as an attachment; an attached file names the address too, in case a filter dropped it.
The sender must pass DMARC; only the address chooses the file; it goes only to that sender. A person on the list gets it at once; anyone else answers one mail first.
Nobody is added to the list. Limits are in `FILE_LIMIT`; every decision is in `audit`. A file is under 4 MB, because Brevo takes no larger attachment.

## A studio's own domain

`src/domains.ts`. Used only when Brevo, Mailgun and our proof record (`_laiby.<domain>`) all agree. Rechecked every six hours; after two misses the studio goes back
to our domain and its owner gets a mail. A domain that already has mailboxes is refused, and `mail.<domain>` is offered.

`node scripts/e2e-files.cjs` runs both in a real browser against the real server.

## What is kept

- **Log:** `audit`, read by `src/activity.ts`. Full managers see all; managers see all but the team and sign-ins; others nothing.
- **Trash:** 30 days, then the hourly clean-up deletes for good. A person returns only if the studio removed them and they have not left, complained or bounced since.
- **Export:** `src/export.ts`, full managers only, after a fresh second step. The link works once, for two minutes, in the same session; one export at a time.
- **Corrections:** `src/corrections.ts`, for `FOUNDER_EMAIL` only. The tenant role has no access to the table.
