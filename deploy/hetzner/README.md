# Deploying Swenlly System 1 on Hetzner (FD-2)

One Hetzner VPS per environment. `staging` (the founder's "test") and `production` are the **same
stack** with different providers, domains, buckets and sizes. Each server runs, under docker compose:

```
        internet ── 80/443 ──▶  caddy ──▶ web  (ROLE=web, no published port)
                                           │
                               worker      │   (ROLE=worker, no inbound at all)
                                  │        │
                                  └──▶ postgres:16 (volume; on an internal-only network)
 migrate  (one-shot, same image, swenlly_owner)          backup (nightly pg_dump -> Object Storage)
```

Everything runs from **one image**, `ghcr.io/<owner>/swenlly:<tag>`, built by CI when you push a `v*` tag.
The compose files, Caddyfile and scripts come from a git checkout of the same tag on the server.

> **Status, honestly.** Nothing here has run on a Hetzner server, and no Docker daemon was available
> where it was written. See [What is verified, and what the first boot verifies](#what-is-verified-and-what-the-first-boot-verifies).
> Treat the first staging boot as the test of this directory, and read the failure messages: the scripts
> are written to stop loudly rather than continue half-configured.

Contents: [Decisions and assumptions](#decisions-and-assumptions) · [Sizing](#sizing) ·
[Before you start](#before-you-start) · [DNS](#dns-records) · [Server setup](#server-setup-once-per-environment) ·
[Object Storage](#object-storage) · [Configure](#configure) · [Publish the image](#publish-the-image) ·
[First boot](#first-boot) · **[Founder checklist](#founder-first-boot-checklist-staging)** ·
[Production](#production) · [Day 2](#day-2) · [TRUST_PROXY](#trust_proxy) · [Failure modes](#what-breaks-and-how-to-recover)

---

## Decisions and assumptions

| Decision | Why |
|---|---|
| `NODE_ENV=production` in **both** environments | Staging is only a faithful test if every fail-fast interlock in `config.ts` is on there too. "Staging" differs by providers, domains, buckets and size, not by relaxed rules. |
| Two env files per environment: `<env>.env` (everything `config.ts` reads) and `<env>.compose.env` (host, image, Postgres superuser/owner passwords, backup keys) | Least privilege. `web`/`worker` get only the first. A code-execution bug in `web` must not yield the backup bucket key, the superuser password, or the **schema-owner** password (the owner can disable RLS; the four-role design would be decorative). `DATABASE_OWNER_URL` is blank in the app file on purpose: only the one-shot `migrate` container receives it. |
| Postgres in a container on the same host, **no HA**, RPO 24 h | Founder decision FD-2 (cost). The price is owning backups and patching: see [Failure modes](#what-breaks-and-how-to-recover). |
| Backups: nightly `pg_dump --format=custom`, **encrypted client-side** with `BACKUP_PASSPHRASE`, 14 kept | The dump holds consent records and subscriber addresses and leaves the host. Dumps run as the cluster superuser because RLS is FORCED (runbook §7.1 step 1). WAL archiving / PITR is out of scope. |
| **ASSUMPTION** Hetzner Object Storage endpoint `https://<location>.your-objectstorage.com` (`fsn1`, `nbg1`, `hel1`), region string = location code, **path-style** (`BLOB_S3_FORCE_PATH_STYLE=true`) | From Hetzner's S3-compatibility documentation as I know it; not verified against a live bucket. Path-style avoids depending on wildcard DNS for bucket names. `first-boot.sh` runs `scripts/deploy/blob-probe.ts` (the **real adapter**, PUT/GET/HEAD/DELETE) and the backup probe, so a wrong guess fails at first boot, not on the first customer upload. If it fails, try `BLOB_S3_FORCE_PATH_STYLE=false` and the exact endpoint shown in the Hetzner console. |
| **ASSUMPTION** Hetzner Object Storage keys are project-wide (not bucket-scoped) | So the blob bucket and the backup bucket are separate *buckets* but share a key's blast radius within a Hetzner project. Production should live in its **own Hetzner project** (own keys) if that matters to you. `docs/30-runbook.md` asks for least-privilege bucket-scoped credentials; Hetzner may not offer that. |
| Mailgun **region** is a config knob: `MAILGUN_BASE_URL` | Defaults to the US API (`https://api.mailgun.net/v3`). For an EU-region Mailgun account set `MAILGUN_BASE_URL=https://api.eu.mailgun.net/v3` (the only other value `config.ts` accepts: it is host-allowlisted because the Mailgun API key is sent there). A wrong region 401s on route provisioning. The MX hosts differ by region too: copy them from the dashboard. |
| Caddy for TLS; one hostname per environment (`APP_HOST`), the same Caddyfile for both | Automatic Let's Encrypt, HTTP→HTTPS by default. No app headers are duplicated in Caddy: `@fastify/helmet` already sets CSP, `X-Frame-Options`, `Referrer-Policy`, `nosniff` and HSTS (`http/server.ts`). Caddy only adds `Permissions-Policy`, strips `Server`, and redacts the webhook secret path from its access log. |
| TCP 22/80/443 only; HTTP/3 off | Matches the firewall below. |
| Single host ⇒ a release is **not zero-downtime** | `web` is recreated; Caddy holds requests up to 15 s while it comes back. Acceptable for one customer and a staging box; revisit if that changes. |

## Sizing

Assumptions come from `docs/review/27-performance.md`: the MVP scale ceiling it measured is **10 000
subscribers in one tenant, ~227 000 broadcast recipients, 50 000 inbound messages, 100 000 queue rows, three
tenants**, where every dashboard read it flagged is milliseconds after its fixes. That is a database well
under 1 GB and a single-digit requests-per-second workload. The pools in `db/pool.ts` (20 + 10 + 5 per process)
bound Postgres connections at 70 for `web` + `worker` (`max_connections=120`).

| | Spec (choose by spec; Hetzner renames plans: the `CX22`/`CX32` lines have successors) | Why |
|---|---|---|
| staging | **2 vCPU / 4 GB RAM / ~40 GB SSD** (CX22-class) | Same containers as production with ~1.5 GB for Postgres; `PG_SHARED_BUFFERS=384MB`. Enough for the founder to click through and for one real mail round-trip. |
| production | **4 vCPU / 8 GB RAM / ~80 GB SSD** (CX32-class), one size up | Headroom for a broadcast send, the hourly purge sweeps, a nightly `pg_dump` and an occasional restore all landing together; `PG_SHARED_BUFFERS=1GB`. Disk grows with `jobs`, `audit_log`, raw inbound bodies (14-day TTL) and WAL; 80 GB is years of headroom at the measured ceiling. |

Rough running cost (**estimate, not a quote: check the Hetzner console, prices change**): low-to-mid single-digit
EUR/month for the staging server, roughly double for the production one, plus Object Storage's base fee (a few EUR/month
including a terabyte). Add Hetzner's optional server backups (~20% of the server price) if you want
whole-server snapshots as a second line: they do **not** replace the logical dumps.

## Before you start

You need accounts and values for: a Hetzner Cloud project (and Object Storage), a GitHub token that can read
the image (below), Mailgun (US or EU region, see `MAILGUN_BASE_URL`; a receiving subdomain per environment), Brevo (sender domain per environment),
the Google Workspace OAuth client + refresh token and root folder id, Zoho WorkDrive client/refresh token/team
folder id (`docs/30-runbook.md` §1, §2), an inbox that will actually be read for operator alerts
(`OPERATOR_ALERT_EMAIL`, or alternatively `OPERATOR_ALERT_WEBHOOK_URL` plus `OPERATOR_ALERT_WEBHOOK_SECRET`: `config.ts` refuses to boot with any live provider unless at least one of the two destinations is set), and two hostnames:

| | app host | mail subdomain (`PLATFORM_MAIL_DOMAIN`) |
|---|---|---|
| staging | `staging.swenlly.com` | `mg-staging.swenlly.com` (the founder's "separate Mailgun subdomain") |
| production | `app.swenlly.com` | `mg.swenlly.com` |

These names are **examples** baked into the env examples (`scripts/env-example.ts`); change them to yours before
`gen-secrets.sh`, and keep `APP_BASE_URL` (app env) and `APP_HOST` (compose env) in step: the scripts check that.

## DNS records

Create these before first boot (the public health check needs the A record; the mail checklist needs the rest).

**App host** (`staging.swenlly.com` / `app.swenlly.com`): an `A` record to the server's IPv4 address.
**Do not publish an `AAAA` record yet.** Docker's published ports do not preserve the client address for
IPv6 by default, so every IPv6 client would look like one address to the per-IP login throttle
(`http/ipGate.ts`). The per-account lockout is unaffected, but fix IPv6 properly (Docker `ip6tables`) before adding it.

**Mail subdomain** (`PLATFORM_MAIL_DOMAIN`), what the repo specifies:

| Record | For | Source |
|---|---|---|
| `MX` → Mailgun, priority 10 (two hosts) | inbound mail to `cust-<slug>+…@<mail subdomain>` reaches Mailgun | runbook §2 "Mailgun (inbound routes)" step 1. Copy the exact MX hosts from the Mailgun dashboard for the domain (historically `mxa.mailgun.org` and `mxb.mailgun.org`; US-region hosts shown; the EU region has its own, see Decisions). |
| SPF `TXT`, DKIM (`CNAME`/`TXT`), `_dmarc` `TXT` | outbound mail from the same subdomain through **Brevo** must authenticate | runbook §2 "Brevo" steps 1-2. Copy the values from Brevo's domain-authentication page; start `_dmarc` at `p=none`. |
| 3 × `CNAME` `<token>._domainkey.<mail subdomain>` → `<token>.dkim.amazonses.com` | **Amazon SES** Easy DKIM (coexists with Brevo's selector) | runbook §2b. The three tokens are shown in the SES console for the domain identity. |
| `MX` 10 `feedback-smtp.eu-central-1.amazonses.com` on `bounce.<mail subdomain>` | SES custom MAIL FROM (bounce handling aligned with the From domain) | runbook §2b. **Must be a subdomain**: `<mail subdomain>`'s own MX is Mailgun's (inbound). |
| `TXT` `"v=spf1 include:amazonses.com ~all"` on `bounce.<mail subdomain>` | SPF for the MAIL FROM subdomain | runbook §2b. Keep `_dmarc` at `p=none`. |
| SNS topic access policy: `SNS:Publish` only for `ses.amazonaws.com`, `aws:SourceAccount` = our account | a foreign AWS account must not be able to publish a validly signed delivery event into our topic (AS-02) | **required founder step**, runbook §2b step 3a, with the JSON. Not a DNS record; listed here so the go-live checklist has one place to look. |

Not specified by the repo, therefore **verify in the dashboards**: Mailgun may also ask for its own SPF/DKIM `TXT`
before it reports the domain as verified even for receive-only use. A name can carry only **one** SPF record, so if
Mailgun asks for one, merge both `include:` mechanisms into a single `TXT`. The **route itself is not DNS**: it is created
by `scripts/create-tenant.ts` through Mailgun's Routes API (`match_recipient("^cust-<slug>(\+.+)?@<mail subdomain>$")`,
`forward("https://<APP_HOST>/hooks/inbound/<INBOUND_WEBHOOK_PATH_SECRET>/mime")`, then `stop()`).

## Server setup (once per environment)

Ubuntu 24.04 LTS, created in the Hetzner console with your SSH key. Then:

1. **Cloud Firewall** (Hetzner console, attach to the server): inbound **TCP 22, 80, 443** only (restrict 22 to
   your IP if it is static). Do this in the Hetzner firewall, not only in `ufw`: Docker publishes ports by
   editing `iptables` directly and **bypasses `ufw`**. (Only Caddy publishes anything; `scripts/deploy/check.sh`
   asserts that.) Optionally also `ufw allow 22,80,443/tcp && ufw enable` as a second layer.
2. **Non-root deploy user**, key-only SSH:
   ```
   adduser --disabled-password --gecos "" deploy && usermod -aG sudo,docker deploy   # docker group is root-equivalent
   install -d -m 700 -o deploy -g deploy /home/deploy/.ssh && cp ~/.ssh/authorized_keys /home/deploy/.ssh/ && chown deploy:deploy /home/deploy/.ssh/authorized_keys
   sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin no/; s/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config && systemctl reload ssh
   apt-get update && apt-get -y install unattended-upgrades fail2ban git curl openssl
   ```
   (Do this from the root session and confirm you can log in as `deploy` in a **second** terminal before closing the first.)
3. **Docker Engine + compose plugin** from Docker's apt repository (follow docs.docker.com/engine/install/ubuntu,
   "Install using the apt repository"), then `docker compose version` as `deploy`. Docker's default
   `json-file` logs are rotated per container by the compose files (10 MB × 5).
4. **Checkout** (as `deploy`):
   ```
   sudo install -d -o deploy -g deploy /opt/swenlly && git clone https://github.com/<owner>/swenllyMailing /opt/swenlly
   cd /opt/swenlly && git fetch --tags && git checkout v<release>      # the tag CI published
   ```
   Only `deploy/hetzner`, `scripts/deploy`, `db/roles/roles.sql` and `db/policies/rls.sql` are used from the checkout.
5. **Pull access to the image**: create a GitHub personal access token with `read:packages`, then
   `echo "$TOKEN" | docker login ghcr.io -u <github-username> --password-stdin`. (Not needed if you make the package public.)

## Object Storage

In the Hetzner console create **two buckets per environment** in one location (e.g. `fsn1`), both private:
the canonical-file-bytes bucket (`BLOB_S3_BUCKET`, default `swenlly-staging-blobs` / `swenlly-prod-blobs`) and the
backup bucket (`BACKUP_S3_BUCKET`, `swenlly-staging-backups` / `swenlly-prod-backups`). Bucket names are unique
within a location: rename if taken. Create an access key pair and keep it for the next step.
Turn on **bucket versioning or object lock on the blob bucket if Hetzner offers it** (a `delete` is a real delete).

## Configure

On the server, in `/opt/swenlly`:

```
scripts/deploy/gen-secrets.sh staging        # creates env/staging.env + env/staging.compose.env (mode 600) and generates
                                             #   SESSION_SECRET, both webhook path secrets, TOKEN_KEK, all DB passwords, BACKUP_PASSPHRASE
$EDITOR deploy/hetzner/env/staging.env       # paste provider credentials; set APP_BASE_URL, PLATFORM_MAIL_DOMAIN
$EDITOR deploy/hetzner/env/staging.compose.env   # APP_HOST, ACME_EMAIL, Object Storage keys
```

* `gen-secrets.sh` never invents a provider credential and never rotates a value that is already set.
  It prints what is still `replace-me`; `first-boot.sh` and `release.sh` **refuse to run while any remain**
  (a live provider with a placeholder key boots fine and fails at runtime).
* **Back up `BACKUP_PASSPHRASE` and `TOKEN_KEK` off the server** (a password manager). Lose the first and
  every backup is unreadable; lose the second and stored customer Drive tokens are unreadable.
* Keep `NODE_ENV=production`, `INBOUND_AUTHRESULTS_VERIFIED=false`, `GOOGLE_CONNECT_ENABLED=false` for now.
  `MAILGUN_INBOUND_AUTHSERV_ID=mx.mailgun.org` is set explicitly (production requires it in the raw
  environment) but is **unverified** until the runbook §2 capture confirms it.
* The generated files are `deploy/hetzner/env/*.example`. They are produced from `config.ts`
  by `npx tsx scripts/env-example.ts`; `apps/api/test/unit/deploy-env.test.ts` fails the build when a
  variable in `config.ts` is missing from either file, when an example no longer boots under the production
  interlocks, or when a compose `${VAR}` has no definition. **Never hand-edit an `.example`.**

## Publish the image

From your machine, once the branch is green:

```
git tag v0.1.0 && git push origin v0.1.0
```

`.github/workflows/ci.yml` runs the existing job and `deploy-config`; only when both pass does `publish-image`
build the `Dockerfile`, smoke-run it (it must refuse to start without configuration, proving `tsx` and the layout),
and push `ghcr.io/<owner>/swenlly:v0.1.0`. This is also the **first time `docker build` has ever run on this
Dockerfile** (`docs/design/16-deploy.md` §7): watch that job.

## First boot

```
cd /opt/swenlly && git fetch --tags && git checkout v0.1.0
sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=v0.1.0/' deploy/hetzner/env/staging.compose.env
scripts/deploy/first-boot.sh staging \
  --tenant-slug <slug> --tenant-name "<display name>" --owner-email <founder@example.com>
```

It prints each of its 11 steps: preflight → `compose config` + `caddy validate` → pull/build → postgres up → roles
(`roles.sql` **only**, never `test-roles.sql`) + role passwords → database with the REVOKE/GRANT block (**including
`swenlly_secrets`**, mirroring `scripts/db-up.sh`; a test asserts the two stay identical) → migrate → start
web/worker/caddy/backup → Object Storage probes → tenant (talks to the **real** Mailgun Routes API) →
`GET https://<APP_HOST>/healthz` through Caddy. It is idempotent: fix the cause and run it again. Use
`--no-public-check` if DNS is not pointed yet. **The owner password `create-tenant.ts` prints appears once: save it.**

## Founder first-boot checklist (staging)

Do this on staging before production exists. Expected results are in italics; anything else is a finding to report.

1. **Sign in.** Open `https://staging.swenlly.com`, sign in with the owner email and the printed password.
   *The Hebrew/RTL dashboard loads.* (Browser padlock valid: Caddy got a certificate.)
2. **Health.** `curl https://staging.swenlly.com/healthz` → *`{"ok":true,…}`* (that endpoint pings the database).
   Then on the server `scripts/deploy/status.sh staging` → *`web`, `worker`, `postgres`, `caddy`, `backup` all healthy;
   "worker: healthy"* (the worker has no port: its health is its liveness file, `docs/design/16-deploy.md` §8).
3. **Tenant.** Created by `first-boot.sh`. To create another:
   `cd /opt/swenlly/deploy/hetzner && docker compose -p swenlly-staging --env-file env/staging.compose.env -f docker-compose.yml -f docker-compose.staging.yml run --rm -T --no-deps web node_modules/.bin/tsx scripts/create-tenant.ts --slug … --name … --owner-email …`
   (re-running for an existing slug resets that owner's password and resumes an unfinished route, it creates nothing twice).
4. **Mailgun route.** *In the Mailgun dashboard → Receiving → Routes there is a route whose expression is
   `match_recipient("^cust-<slug>(\+.+)?@mg-staging.swenlly.com$")`, forwarding to
   `https://staging.swenlly.com/hooks/inbound/<secret>/mime`.* If tenant creation reported an auth/permanent error, fix the key
   or the domain and re-run it (step 3). Also set Mailgun's HTTP webhook signing key into `MAILGUN_WEBHOOK_SIGNING_KEY`.
5. **First test mail → it must QUARANTINE.** From a real mailbox send a mail to `cust-<slug>+subscribe@mg-staging.swenlly.com`.
   *It does **not** subscribe anyone: with `INBOUND_AUTHRESULTS_VERIFIED=false` every inbound message quarantines as
   `authresults_unverified`.* Look at the dashboard's inbound/quarantine view, or on the server:
   `docker compose … exec postgres psql -U postgres -d swenlly -c "SELECT would_have_been, count(*) FROM inbound_quarantine GROUP BY 1"`
   (runbook §2 step 4c). **This quarantine is the interlock working, not a bug.** If the mail never shows up at all: MX/route/webhook
   problem: check the Mailgun logs, then `docker compose … logs web`.
6. **Run the forged-message experiment** from `docs/30-runbook.md` §2 step 4(c)-(f), *verbatim*: read `GET /api/inbound/diagnostics`,
   confirm one **provider-sourced** authserv-id equal to `MAILGUN_INBOUND_AUTHSERV_ID`, then hand-craft the message whose own
   `Authentication-Results` header claims that id from a domain you control, and inspect Mailgun's raw webhook POST.
   **Flip the interlock only if Mailgun does not pass your forged line through in the `authentication-results` field.**
   File the evidence (queries, raw payload, date, who). If the forged line *does* arrive intact, **stop and escalate**: do not flip it.
7. **Flip the interlock.** Edit `deploy/hetzner/env/staging.env`: `INBOUND_AUTHRESULTS_VERIFIED=true` (and the corrected
   `MAILGUN_INBOUND_AUTHSERV_ID` if the capture showed a different id), then `scripts/deploy/restart.sh staging`
   (a plain `docker compose restart` does not re-read the env file).
8. **Send again.** *The same subscribe mail is now accepted by the auth gate and goes through the confirmation flow*
   (a confirmation mail comes back; reply "כן" from the same address to activate). A message you released by hand from the
   old quarantine does **not** activate anyone by itself (runbook §2 step 4i).
9. **Brevo outbound.** The confirmation mail in step 8 is sent through Brevo from `mg-staging.swenlly.com`: *it arrives, and its
   headers show SPF/DKIM/DMARC pass for that domain.* Set Brevo's webhook to `https://staging.swenlly.com/hooks/delivery/<DELIVERY_WEBHOOK_PATH_SECRET>`
   with `BREVO_WEBHOOK_TOKEN`; send a small test broadcast from the dashboard to yourself and confirm delivered/bounce events land.
10. **File share.** Upload a file in the dashboard, request it by mail (`cust-<slug>+file-<token>@…`), and confirm: *you receive
    it (Zoho public link / Drive private share / attachment per lane), and the object `sha256/<digest>` exists in the blob bucket*
    (this is the first real use of the S3 adapter under load beyond the probe).
11. **Backups.** `docker compose … run --rm -T --no-deps -e BACKUP_DEST=s3 --entrypoint /deploy/backup.sh backup run` then
    `scripts/deploy/status.sh staging` → *a `swenlly-swenlly-<stamp>.dump.enc` is listed.* Then rehearse the restore:
    `scripts/deploy/restore.sh staging` (no `--promote`) → *7/7 steps pass, nothing pending, live database untouched.*
    Drop the drill copy afterwards (the script prints the command).
12. **(Optional) Customer-connected Google Drive.** Only after `docs/30-runbook.md` §2a G1-G6 are cleared:
    set `GOOGLE_CONNECT_ENABLED=true` in `staging.env` (`TOKEN_KEK` and `DATABASE_SECRETS_URL` were generated for this;
    `APP_BASE_URL` must be `https://`), `scripts/deploy/restart.sh staging`, and exercise connect/disconnect.

## Production

Repeat **Server setup**, **Object Storage**, **Configure**, **DNS** and **First boot** with `production`
(different keys, ideally a separate Hetzner project; different mail subdomain and Mailgun/Brevo senders;
`gen-secrets.sh production`). Do **not** copy staging's env file or secrets. Run the checklist's items 1-11 on production
with a tenant that is not a real customer *before* a real customer's mail points at it. Keep
`INBOUND_AUTHRESULTS_VERIFIED=false` until the runbook §2 experiment has been run **against production's own Mailgun
domain**, and file that evidence separately.

## Day 2

All scripts take the environment first and run on the server from `/opt/swenlly`.

| Task | Command |
|---|---|
| Deploy a new tag | `git fetch --tags && git checkout vX.Y.Z && scripts/deploy/release.sh production vX.Y.Z` (pull → pre-release backup → migrate → web → worker → public health check; **auto-restores the previous tag if the new one fails**, except after a stop-first migration, below) |
| Roll back the image | `scripts/deploy/release.sh production --rollback` (no migration is run). Refused after a stop-first migration: it prints how to go back instead |
| Re-read an edited env file | `scripts/deploy/restart.sh production` |
| What is running / backups | `scripts/deploy/status.sh production` |
| Logs | `docker compose -p swenlly-production --env-file deploy/hetzner/env/production.compose.env -f deploy/hetzner/docker-compose.yml -f deploy/hetzner/docker-compose.production.yml logs -f web` |
| Backup now | `… run --rm -T --no-deps -e BACKUP_DEST=s3 --entrypoint /deploy/backup.sh backup run` |
| Restore drill (monthly) | `scripts/deploy/restore.sh production` (restores into a new `swenlly_restored_<stamp>` database, leaves live untouched) |
| Disaster recovery | `scripts/deploy/restore.sh production --promote` (stops web+worker, swaps the databases, keeps the old one as `…_pre_restore_<stamp>`) |
| Re-check the deploy files | `bash scripts/deploy/check.sh` |

**Stop-first migrations.** Some migrations leave a schema the running release cannot live with: it would break, or mail something wrong.
`db/release-notes.txt` lists them with the reason, and `release.sh` asks the new image which of them are pending before it changes anything. If there is one:

1. it stops web and worker, then takes the dump, then migrates. **The site is down from the stop until the new web is healthy** (the dump and the migration, usually minutes).
   Inbound mail and delivery events are retried by their providers. Pick a quiet hour, not before Shabbat;
2. if the migration fails before any of them is in, the old release is started again by itself;
3. after that the old image is **never** started again: not when the new one is unhealthy, not on a second run, not by `--rollback`. Fix and run a newer tag, or go back.

Going back means restoring the dump. The script prints these lines with the real names; `release.sh <env> --rollback` prints them again:

```
cd /opt/swenlly
git checkout <old tag>
sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=<old tag>/' deploy/hetzner/env/<env>.compose.env
scripts/deploy/restore.sh <env> --from <the dump's name> --promote
printf '%s\n' <old tag> > deploy/hetzner/.state/<env>.current_tag
rm -f deploy/hetzner/.state/<env>.no_way_back deploy/hetzner/.state/<env>.restore_point
```

Set IMAGE_TAG **before** the restore: `--promote` migrates and starts whatever image it names, so with the new tag it would migrate forward again. What was
written after the dump stays in `<db>_pre_restore_<stamp>`: look there for people who unsubscribed in between, **before** any mailing leaves. The bucket keeps
the newest dumps only (`BACKUP_RETENTION_COUNT`): copy this one aside if you are not sure yet.

`scripts/deploy/restore.sh` is the compose-topology variant of `docs/30-runbook.md` §7.1 and of `scripts/restore-drill.sh`:
the same sequence (roles.sql only, restore as the superuser, `rls.sql` re-applied **as `swenlly_owner`**, `migrate --status`),
run against the container. `restore-drill.sh` remains the full scratch-cluster rehearsal for a dev machine.

## TRUST_PROXY

`TRUST_PROXY=true` is set in both env files and is correct **only because** (a) `web` publishes no port (the compose model check
asserts only Caddy publishes anything, and only 80/443), so every request reaches the app through Caddy, and (b) Caddy's `reverse_proxy`
with no `trusted_proxies` configured discards a client-supplied `X-Forwarded-For` and sets its own (overwrite, never append),
which is the condition `docs/design/16-deploy.md` §6 and `http/ipGate.ts` require. **Verify once, deliberately, on staging**
(the app logs no client address, so the observable is the per-IP login throttle in `ipGate.ts`): from one machine, send repeated
failed logins to `https://staging.swenlly.com` while rotating a forged `X-Forwarded-For` header on each request
(`curl -H 'X-Forwarded-For: 203.0.113.<n>' …`). *They must still be throttled as one client.* If each forged address gets a fresh
allowance, a proxy in the path is appending instead of overwriting: set `TRUST_PROXY=false` and investigate. Record the result in the runbook.
Do not add `trusted_proxies` to the Caddyfile, do not put another proxy in front
without revisiting this, and keep IPv6 off until Docker preserves its source address. The per-IP gate is defence in depth: the authoritative
controls (per-account lockout, per-reset-code attempt burn) are IP-independent.

## What breaks, and how to recover

| Failure | Effect | Recovery |
|---|---|---|
| Container crash | `restart: unless-stopped` brings it back; the job queue is leased, the stale-job reaper reclaims work after `JOB_STALE_AFTER_MS`, handlers are idempotent | none needed; look at `status.sh` |
| Bad release | `release.sh` restores the previous tag automatically if web/worker/health fail; a failed migration leaves the old release serving. After a stop-first migration nothing is restored by itself: see "Stop-first migrations" | fix and re-release; `--rollback` for a bad release that passed health |
| Bad **non-backward-compatible** migration | image rollback cannot undo it, and `release.sh` refuses to try | the commands `release.sh <env> --rollback` prints: old tag, then `restore.sh --from <dump> --promote` |
| Disk full / data volume lost / host dead | **total outage; data since the last nightly dump (up to 24 h) is lost** (RPO 24 h). The canonical file bytes survive in the blob bucket; Drive/Zoho copies are delivery channels | new server → Server setup → Configure (same env files, same `BACKUP_PASSPHRASE`) → `first-boot.sh` → `restore.sh --promote` |
| Postgres corruption / bad data | same as above, from the last good dump | `restore.sh` into a scratch database first, inspect, then `--promote` |
| Backup silently stops | the `backup` container turns **unhealthy** after 26 h without a success | `status.sh` shows it; check `logs backup` (key, passphrase, bucket) |
| Caddy cannot get a certificate | HTTPS down | DNS A record, ports 80/443 open (Hetzner firewall!), `logs caddy` |
| Object Storage outage | `PROVIDER_BLOB=s3` calls fail: uploads and file requests fail until it returns; backups retry the next night | wait; nothing local holds file bytes |
| Lost `BACKUP_PASSPHRASE` / `TOKEN_KEK` | backups unreadable / stored customer Drive tokens unreadable | restore the secret from your password manager (hence "store off-host") |

## What is verified, and what the first boot verifies

**Verified in the build sandbox (no Hetzner, no Docker daemon):**

* `docker compose config` succeeds for staging and production, and structural assertions hold on the resolved model:
  only Caddy publishes ports (80/443); `web`/`worker` receive no Postgres/owner/backup/AWS variable and a blank
  `DATABASE_OWNER_URL`; `migrate` holds exactly the owner URL; `postgres` is only on the `internal` network; every service
  has a restart policy, memory limit and rotated json-file logging; web/worker wait for `migrate` to complete.
* The env examples are generated from `config.ts`; a test fails if any variable is missing (made to fail on purpose by deleting one),
  if an example is stale, if a compose `${VAR}` is undefined (also made to fail), if the `swenlly_secrets` GRANT mirror of `db-up.sh` drifts
  (also made to fail), and the examples, with secrets filled in, **boot under every production interlock**
  (that test found two real things: `OPERATOR_ALERT_EMAIL` is mandatory, and a blank `CANARY_FETCH_PROXY_URL=` is rejected as an invalid URL).
* `backup.sh` run against a real Postgres: dump → verify → encrypt → upload → verify size → prune to N; fetch/decrypt round-trip;
  wrong passphrase refused; missing passphrase and a failed dump both mark the container unhealthy and never prune.
* `gen-secrets.sh` (idempotent, correct URL passwords) and `preflight_env` (each rule made to fail once).
* `first-boot.sh` steps 1-8 and `restore.sh` (including `--promote` and the `pg_signal_backend` refusal) executed end to end **against the sandbox
  Postgres through a `docker` shim**: that exercises the SQL, ordering and the real `migrate.ts`, not Docker, not Caddy, not the network.
* `bash -n` on every script. `shellcheck` was not installed in the sandbox (CI runs it). `caddy validate` was not run here (the sandbox policy blocked
  executing a downloaded binary): the `log … format filter` syntax was checked against Caddy's documentation only. CI's `deploy-config` job runs it.

**Not verified, and what will tell you** (first staging boot):

| Unverified | Verified by |
|---|---|
| `docker build` of the real `Dockerfile` | CI `publish-image` (builds, smoke-runs, then pushes) |
| The pushed image pulls on the server | `first-boot.sh` step 3 |
| Caddy accepts the Caddyfile, gets a certificate, proxies | `first-boot.sh` steps 2 and 11, checklist item 1 |
| Postgres container init (`--locale=C`, scram, the socket-trust `docker exec` path) | `first-boot.sh` steps 4-6 |
| **Hetzner Object Storage endpoint/region/path-style, both buckets** | `first-boot.sh` step 9 (real adapter + CLI) |
| `aws-cli` from the Alpine package works against Hetzner (checksum env vars set per aws-cli ≥ 2.23 behaviour) | step 9 backup probe, checklist item 11 |
| Container healthchecks and `service_completed_successfully` ordering | `status.sh`, `first-boot.sh` step 8 |
| Mailgun route creation, MX, webhook signature, the real authserv-id | checklist items 4-8 |
| Brevo/Zoho/Drive credentials and DNS | checklist items 9-10 |
| That compose recreates `web` when its env file changed (`restart.sh` forces it anyway) | checklist item 7 |
