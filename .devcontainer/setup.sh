#!/usr/bin/env bash
# One-time Codespaces / dev-container setup: PostgreSQL 16, dependencies, the local cluster
# (scripts/db-up.sh — the same no-Docker cluster the repo uses everywhere), a seeded demo tenant,
# and the built dashboard. Fake providers only: nothing here can send real mail or charge a card.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -x /usr/lib/postgresql/16/bin/pg_ctl ]; then
  sudo apt-get update -y
  sudo apt-get install -y postgresql-common
  sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
  sudo apt-get install -y postgresql-16 postgresql-client-16
fi

npm ci
sudo env "PATH=$PATH" bash scripts/db-up.sh --with-test-roles
sudo env "PATH=$PATH" npm run db:migrate
sudo env "PATH=$PATH" npm run db:test-template
PGHOST=/tmp/pgsock PGPORT=55432 npx tsx scripts/seed-dev.ts --database swenlly
# Billing is ON in development: let the demo trial send broadcasts (§5.4 operator approval).
if [ -f scripts/billing.ts ]; then
  PGHOST=/tmp/pgsock PGPORT=55432 npx tsx scripts/billing.ts approve-trial --slug shop --operator devcontainer --local || true
fi
npm run web:build
echo "setup done — the dashboard starts on port 3000 (owner@example.com / swenlly-dev-password)"
