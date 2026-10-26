#!/usr/bin/env bash
# Start the app on port 3000 in the background, serving the built dashboard. Runs on every
# Codespace start. The public https URL Codespaces forwards is used as APP_BASE_URL so cookies and
# the one-click unsubscribe header see the real origin; because that origin is not loopback, the
# config requires non-default secrets (RT2-09) — random ones are generated per start.
set -euo pipefail
cd "$(dirname "$0")/.."
sudo env "PATH=$PATH" bash scripts/db-up.sh >/dev/null

if [ -n "${CODESPACE_NAME:-}" ]; then
  BASE="https://${CODESPACE_NAME}-3000.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
else
  BASE="http://localhost:3000"
fi
rnd() { head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'; }

pkill -f "apps/api/src/main.ts" 2>/dev/null || true
NODE_ENV=development PORT=3000 LOG_LEVEL=info \
APP_BASE_URL="$BASE" TRUST_PROXY=true \
PLATFORM_MAIL_DOMAIN=mg.swenlly.test \
DATABASE_URL='postgres://swenlly_app@/swenlly?host=/tmp/pgsock&port=55432' \
DATABASE_SYSTEM_URL='postgres://swenlly_system@/swenlly?host=/tmp/pgsock&port=55432' \
SESSION_SECRET="$(rnd)" INBOUND_WEBHOOK_PATH_SECRET="$(rnd)" DELIVERY_WEBHOOK_PATH_SECRET="$(rnd)" \
PROVIDER_BLOB=fs \
nohup npx tsx apps/api/src/main.ts > /tmp/swenlly.log 2>&1 &
echo "Swenlly is starting at $BASE (log: /tmp/swenlly.log) — sign in as owner@example.com / swenlly-dev-password"
