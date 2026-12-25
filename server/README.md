# Laiby server

People join by mailing an address, get one reply, and appear on the owner's screen at once. Node 22 runs the TypeScript directly; there is no build step.

## Try it on your computer

```bash
cd app && npm install && npm run build && cd ../server && npm install
npm run tenant -- "סטודיו אגוז" egoz owner@example.com
npm start
```

Open http://localhost:8787 and sign in with the owner's address. Without provider keys, mail (including the sign-in code) is printed in the terminal, not sent. Data is kept in `server/data`.

## Settings

Environment variables, or a `.env` file here (never committed). With `NODE_ENV=production` the server refuses to start without the first five.

| Name | Meaning |
|---|---|
| `DATABASE_URL` | PostgreSQL, `postgres://…`. The user must be allowed to create the role `laiby_app` on the first start |
| `MAIL_DOMAIN` | The domain of all join addresses |
| `PUBLIC_URL` | The address of the site, `https://…` |
| `MAILGUN_SIGNING_KEY` | Mailgun's HTTP webhook signing key |
| `BREVO_KEY` | Brevo API key, for sending |
| `BREVO_HOOK_TOKEN` | A long random word that Brevo sends back with bounce reports |
| `PROXIES` | How many proxies stand in front of the server, usually `1`. Needed for a fair sign-in limit |
| `PORT` | Default 8787 |

## Connecting the mail

Not yet tried with live accounts.

1. **Receiving (Mailgun):** point the domain's MX records to Mailgun. Create a route that matches every recipient at the domain and forwards to `<PUBLIC_URL>/hooks/mail/mime`. The address must end in `mime`, so that the raw message arrives and its signature can be checked.
2. **Sending (Brevo):** verify the same domain, with its SPF, DKIM and DMARC records. Add a webhook for hard bounces, invalid addresses and complaints to `<PUBLIC_URL>/hooks/brevo`, with bearer token `BREVO_HOOK_TOKEN`.
3. Run **one** server process: live updates and the sign-in limit are kept in its memory. The mail queue itself is safe with several.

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

## Files

`inbound.ts` receiving and joining · `people.ts` what the owner sees and does · `mail.ts` building, queue, Brevo · `http.ts` web, sign-in, live updates · `schema.sql` tables; PostgreSQL itself keeps studios apart

## Checks

```bash
npm run check
node scripts/e2e.cjs
```

`TEST_DATABASE_URL=postgres://…` runs the tests on a real PostgreSQL. **It empties that database.**
