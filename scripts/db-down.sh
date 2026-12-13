#!/usr/bin/env bash
# Stop the local cluster. The data directory is left intact; db-up.sh brings it back.
# `--destroy` also deletes the data directory, so the next db-up.sh is a true from-scratch build.
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/db-env.sh

if cluster_is_up; then
  echo "==> stopping cluster at ${SWENLLY_PGDATA}"
  as_postgres "${PGBIN}/pg_ctl -D '${SWENLLY_PGDATA}' -m fast -w -t 30 stop"
else
  echo "==> not running"
fi

if [ "${1:-}" = "--destroy" ]; then
  echo "==> destroying ${SWENLLY_PGDATA}"
  rm -rf "${SWENLLY_PGDATA:?}"
fi
