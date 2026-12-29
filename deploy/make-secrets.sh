#!/usr/bin/env bash
# Writes db.env and laiby.env with fresh passwords. Never overwrites, so running it again is safe.
set -euo pipefail
cd "$(dirname "$0")"; umask 077
if [[ -e db.env || -e laiby.env ]]; then echo "db.env or laiby.env already exists. Nothing was changed."; exit 1; fi
pass=$(openssl rand -hex 24); hook=$(openssl rand -hex 24)
printf 'POSTGRES_USER=laiby\nPOSTGRES_DB=laiby\nPOSTGRES_PASSWORD=%s\n' "$pass" > db.env
cat > laiby.env <<EOF
DATABASE_URL=postgres://laiby:$pass@laiby-db:5432/laiby
MAIL_DOMAIN=laiby.app
PUBLIC_URL=https://laiby.app
PROXIES=1
BREVO_HOOK_TOKEN=$hook
# Fill these two here on the server. Never send them in a chat.
MAILGUN_SIGNING_KEY=
BREVO_KEY=
# Optional: lets studios connect a domain of their own. A Mailgun API key (not the signing key).
MAILGUN_API_KEY=
MAILGUN_REGION=eu
EOF
echo "Ready. Now fill MAILGUN_SIGNING_KEY and BREVO_KEY in $(pwd)/laiby.env"
