#!/usr/bin/env bash
# Full from-scratch rebuild: destroy the cluster, initdb, roles, databases, schema.
# This is the command CI runs, and the one that proves db-up.sh really works from nothing.
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/db-down.sh --destroy
bash scripts/db-up.sh
npm run db:migrate
npm run db:test-template
