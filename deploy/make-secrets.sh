#!/usr/bin/env bash
# Writes db.env and laiby.env with fresh passwords. Never overwrites, so running it again is safe.
set -euo pipefail
cd "$(dirname "$0")"; umask 077
if [[ -e db.env || -e laiby.env ]]; then echo "db.env or laiby.env already exists. Nothing was changed."; exit 1; fi
pass=$(openssl rand -hex 24); key=$(openssl rand -hex 32)
printf 'POSTGRES_USER=laiby\nPOSTGRES_DB=laiby\nPOSTGRES_PASSWORD=%s\n' "$pass" > db.env
cat > laiby.env <<EOF
DATABASE_URL=postgres://laiby:$pass@laiby-db:5432/laiby
MAIL_DOMAIN=laiby.app
PUBLIC_URL=https://laiby.app
PROXIES=1
# Locks the secrets of the second sign-in step. Keep a copy apart from the backups: without it, everyone sets a new second step.
SECRET_KEY=$key
# Fill these four here on the server. Never send them in a chat.
AMAZON_KEY_ID=
AMAZON_SECRET=
# The 12 digits of the account, without hyphens.
AMAZON_ACCOUNT=
# The address you sign in with, not at laiby.app. Only you see the tickets, which hold every question to support@.
FOUNDER_EMAIL=
AMAZON_REGION=eu-north-1
# Optional: "Sign in with Google". A client ID is public, not a secret. See README.md, step 6.
GOOGLE_CLIENT_ID=
# Where errors are reported: the project "laiby" in Sentry. The address is public, not a secret. Empty turns it off.
SENTRY_DSN=https://d68c86b8f5c88011d3e4049148676844@o4512686833860608.ingest.de.sentry.io/4512687032893520
EOF
echo "Ready. Now fill AMAZON_KEY_ID, AMAZON_SECRET, AMAZON_ACCOUNT and FOUNDER_EMAIL in $(pwd)/laiby.env"
