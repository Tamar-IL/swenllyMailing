# Putting Laiby on `laiby.app`

One stack, `laiby`: the site (`laiby-web`) and its database (`laiby-db`). It runs on the shared server whose ports 80 and 443
belong to the server's own Caddy, a service of the system and not a container. Laiby opens one door, `127.0.0.1:8787`, which only the server itself can reach, and does not touch the older system at `mailing.swenlly.com`.

**Not yet tried:** `docker build` on the real server, and Laiby with a live Amazon account. Everything else here was run; see `docs/progress.md`.

## Addresses

| Address | Use |
|---|---|
| `https://laiby.app` | The site |
| `<studio>@laiby.app`, `<studio>.<group>@laiby.app` | Joining. **The address is the sign-up form**, so it is as short as possible |
| `laiby@laiby.app` | Sign-in codes |
| `info@`, `support@`, `postmaster@`, `abuse@` | Reserved: no studio can take them. Mail to them becomes a ticket on the screen "פניות לתמיכה", which only you see. Nothing is passed on to your own mailbox |

Mail to all of `laiby.app` goes to Amazon, so do not also connect a Zoho or Google mailbox to this domain.
Do not change the mail domain after the first address is printed: the old addresses would stop working.

## 1. Amazon: a key for Laiby

Amazon sends and receives all the mail. The account is the one the older system uses. It is approved for 50,000 mails a day in **Stockholm (`eu-north-1`)**,
so stay in that region. Nothing of the older system is changed, but both share the daily limit **and the reputation**: too many complaints in one stop both.

In the AWS console:

1. **IAM → Policies → Create policy → JSON:** paste `amazon-policy.json` from this folder, and name it `laiby`. Then once more with `amazon-setup-policy.json`, named `laiby-setup`.
2. **IAM → Users → Create user** `laiby`, without console access. Attach both policies.
3. In that user: **Security credentials → Create access key → Application running outside AWS.** Keep the page open for step 2.

Everything else in Amazon is made by a command, in step 2. `laiby-setup` is needed only for that command: take it off the user at the end of step 3.
The key can neither send as `mg.swenlly.com`, the older system's domain, nor change it. Other names under `swenlly.com` can be connected like any customer's, and Laiby takes in only the mail of its own domains.

## 2. Install, on the server

```bash
git clone -b claude/lucid-johnson-m0fvt0 https://github.com/Tamar-IL/swenllyMailing.git /opt/laiby
cd /opt/laiby/deploy
./make-secrets.sh
./settings.sh               # asks for AMAZON_KEY_ID, AMAZON_SECRET, AMAZON_ACCOUNT (12 digits) and FOUNDER_EMAIL (the address you sign in with). Never in a chat
docker compose build
docker compose run --rm laiby-web node src/amazon-setup.ts   # prepares Amazon and prints the DNS records of step 3
RELEASE=$(git rev-parse --short HEAD) docker compose up -d
docker compose logs laiby-web   # "Laiby is running on https://laiby.app"
```

The server refuses to start while a setting is missing or wrong, and says which.

## 3. DNS, in Cloudflare

Save the records that the command printed as a text file, and load it: **DNS → Records → Import and Export**. All are **DNS only** (grey cloud).

| Record | Rule |
|---|---|
| MX on `laiby.app` | Amazon's one host only. Remove Mailgun's, if they are there |
| Three CNAME, `…_domainkey` | Amazon's signature on every mail |
| MX and TXT on `bounce.laiby.app` | Return address of undelivered mail |
| DMARC (TXT on `_dmarc`) | One record. Start with `p=none`; move to `p=quarantine` after two quiet weeks |
| A on `laiby.app` and `www` | The server's IP address |

Then the public address. Other projects depend on this file, so it is copied first and tested before it counts; `reload` keeps the other sites up, and a broken file is refused.

```bash
cp /etc/caddy/Caddyfile /root/Caddyfile.before-laiby
cat Caddyfile.snippet >> /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile
systemctl reload caddy
curl https://laiby.app/health
cd /opt/laiby/deploy && docker compose run --rm laiby-web node src/amazon-setup.ts
```

The second run connects Amazon to the site, now that it answers. `docker compose logs laiby-web` then says `Amazon is now connected to this server`.
It only adds what is missing, and shows whether the domain is verified. Once it says `verified`, detach `laiby-setup` from the user in IAM.

If Cloudflare's orange cloud is ever turned on for the site, change `PROXIES` to `2` and run `docker compose up -d`.

### Domains of the studios

The screen "דומיין" opens a studio's own domain at Amazon, shows its records and checks them. Nothing needs to be done by hand.
Amazon approves a domain by itself, usually within minutes and at most in three days; Laiby looks again every quarter of an hour.

### Without Amazon

Brevo (sending) with Mailgun (receiving) still works: leave the `AMAZON_…` lines empty and add `BREVO_KEY`, `BREVO_HOOK_TOKEN` (24 characters or more),
`MAILGUN_SIGNING_KEY` and, for the studios' domains, `MAILGUN_API_KEY`. Forward Mailgun's route to `https://laiby.app/hooks/mail/mime`, and run `./brevo-webhook.sh`.

## 4. Open a studio

Sign in at `https://laiby.app` with `FOUNDER_EMAIL`: with no business yet, the screen asks for a name and an address. Sign-up for everyone else is off until it is turned on in the screen "עסקים". The command does the same for someone else:

```bash
docker compose exec laiby-web node src/tenant.ts "סטודיו אגוז" egoz owner@example.com
```

The owner signs in at `https://laiby.app` with a code sent by mail, chooses a second step, and invites the team from "צוות והרשאות". There is no password.

Someone who lost the second step **and** the recovery codes: a full manager of the business resets it from the team screen. When that person is the only one, or belongs to another business too, first make sure by phone who is asking, and then:

```bash
docker compose exec laiby-web node src/tenant.ts reset-second owner@example.com
```

## 5. Before the first customer

Do each one from an ordinary mailbox **and** from a filtered device.

- [ ] The sign-in code arrives, and not in spam
- [ ] A mail to `<studio>@laiby.app` adds the sender, and the reply arrives
- [ ] The reply's details show SPF, DKIM and DMARC as `pass`
- [ ] A mail to many (2 or 3 people) arrives; a picture is seen; **a button opens behind the filter**
- [ ] A mail with an **attached file** arrives in Gmail and on a filtered device, with the file
- [ ] A mail with a **file button**: the button opens a ready mail; the file comes back to a person on the list, and to a stranger after one answer. Try a file close to 4 MB
- [ ] A test domain connects through "דומיין", and a mail sent from it shows `pass`
- [ ] "הסרה" removes the person, and the next mail does not reach them
- [ ] The campaign shows the mail as delivered, so Amazon's reports arrive
- [ ] A mail to `bounce@simulator.amazonses.com`, added as a subscriber, blocks that address
- [ ] A mail to `info@laiby.app` appears under "פניות לתמיכה", and an answer from there arrives
- [ ] The details of the business are filled in `app/src/data/legal.ts`; a lawyer read the privacy policy, and an accessibility expert read the statement (`/#/privacy`, `/#/accessibility`)
- [ ] A backup was made and restored (below)

Then start small and raise the number week by week: the domain has no history. Amazon reviews an account from about 5% returned mails or 0.1% complaints, so old lists go out in parts.

## 6. Google, errors and alerts

**Google sign-in.** In Google Cloud: APIs & Services → Credentials → Create OAuth client ID → Web application. Authorized JavaScript origins: `https://laiby.app` (nothing after it).
No redirect address and no client secret are needed. Put the client ID in `GOOGLE_CLIENT_ID`. On the consent screen, publish the app. Where a filter blocks Google, the button does not appear and the mailed code still works.

**Laiby's writing (OpenAI).** Make a key for this server only, in a project of its own with a monthly limit, at platform.openai.com. Then run `./ai-key.sh` in this folder and start again with `docker compose up -d`. The key is typed here only, never in a chat. Without it everything else works.

**Errors (Sentry).** Create one project (type: Node.js), and put its DSN in `SENTRY_DSN`. The server and the screens both report to it; the screens go through `https://laiby.app/monitor`, because filters may block Sentry itself.
Mail addresses, names and mail text are removed before anything is sent. In the project: Alerts → notify by mail on a new error.
Error places in the screens show the packed file, because source maps are not uploaded.

**Is it alive?** Point a monitor (Sentry Uptime, or any other) at `https://laiby.app/health` every minute or so, with an alert after two failures. It answers 200 with what works, or 503 with what does not.
The jobs (letters, campaigns, domains, tidy) also give Sentry one shared sign of life every five minutes, `laiby-jobs`. A job that fails or falls silent raises an alarm even while the site answers; `/health` names which. It appears in Sentry → Crons after the first minutes. Sentry's free plan has one such alarm and one uptime monitor, which is what Laiby needs.

- [ ] Google signs in an invited address
- [ ] A test error reaches Sentry, and holds no address
- [ ] Stop `laiby-web` for five minutes: the alert arrives

## Every day

```bash
/opt/laiby/deploy/backup.sh                                            # by hand
echo '17 2 * * * root /opt/laiby/deploy/backup.sh' > /etc/cron.d/laiby   # every night
```

Copies stay on the same disk, so also copy `/root/backups/laiby` to another place. To try one, restore it beside the live data:

```bash
docker compose exec laiby-db createdb -U laiby trial
docker compose exec -T laiby-db pg_restore -U laiby -d trial < /root/backups/laiby/<file>.dump
docker compose exec laiby-db psql -U laiby trial -c "select count(*) from subscribers"
docker compose exec laiby-db dropdb -U laiby trial
```

Update: `git pull && docker compose build && RELEASE=$(git rev-parse --short HEAD) docker compose up -d`. Back up first. The database updates itself at start.
Stop: `docker compose down`. This keeps the data; **`down -v` deletes it**.

The live server was installed from an older branch. Once, before the first such update: `git fetch origin claude/lucid-johnson-m0fvt0 && git checkout claude/lucid-johnson-m0fvt0`.

**A copy from before there were teams** needs one new line in `laiby.env` before the update, or the server will not start: `echo "SECRET_KEY=$(openssl rand -hex 32)" >> laiby.env`.
Its owner becomes the first full manager by itself, and everyone signs in once more. Keep `SECRET_KEY` apart from the backups: a backup without it still opens, but everyone must set a new second step.
