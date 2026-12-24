#!/usr/bin/env bash
# Bring a PostgreSQL 16 cluster up from nothing, reproducibly. Idempotent: safe to re-run.
#
#   1. initdb (if the data directory is empty)
#   2. start it on a private socket dir + non-default port
#   3. create the three roles from architecture §5   (db/roles/roles.sql)
#   4. create the dev database and the test-template database, both owned by swenlly_owner
#
# Schema is NOT applied here — run `npm run db:migrate` (or `npm run db:up`, which does both).
#
# --with-test-roles: also apply db/roles/test-roles.sql (Should-fix 1,
# `docs/review/26-code-review-2.md`) — the `pg_signal_backend` grant the test harness's
# `DROP DATABASE ... WITH (FORCE)` teardown needs. NOT applied by default: this flag is for the
# local dev/test cluster this script manages, never for a production restore (see
# `db/roles/test-roles.sql`'s own header and `docs/30-runbook.md` §7).
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/db-env.sh

WITH_TEST_ROLES=0
for arg in "$@"; do
  case "$arg" in
    --with-test-roles) WITH_TEST_ROLES=1 ;;
    *) echo "!! unknown argument: $arg" >&2; exit 1 ;;
  esac
done

echo "==> cluster: PGDATA=${SWENLLY_PGDATA} port=${SWENLLY_PGPORT} socket=${SWENLLY_PGSOCK}"

mkdir -p "${SWENLLY_PGSOCK}"
chown "${SWENLLY_PGSUPERUSER}" "${SWENLLY_PGSOCK}"
chmod 755 "${SWENLLY_PGSOCK}"

if [ ! -s "${SWENLLY_PGDATA}/PG_VERSION" ]; then
  echo "==> initdb (no cluster at ${SWENLLY_PGDATA})"
  mkdir -p "${SWENLLY_PGDATA}"
  chown "${SWENLLY_PGSUPERUSER}" "${SWENLLY_PGDATA}"
  chmod 700 "${SWENLLY_PGDATA}"
  # trust auth: this cluster is a dev/test artefact on a private socket, never a deployed database.
  as_postgres "${PGBIN}/initdb -D '${SWENLLY_PGDATA}' -U '${SWENLLY_PGSUPERUSER}' \
                 --auth-local=trust --auth-host=trust --encoding=UTF8 --locale=C" >/dev/null
else
  echo "==> initdb skipped (cluster already exists)"
fi

if cluster_is_up; then
  echo "==> already running"
else
  echo "==> starting"
  as_postgres "${PGBIN}/pg_ctl -D '${SWENLLY_PGDATA}' -l '${SWENLLY_LOGFILE}' -w -t 30 \
                 -o \"-p ${SWENLLY_PGPORT} -k ${SWENLLY_PGSOCK} -c listen_addresses='' -c max_connections=300\" start"
fi

for _ in $(seq 1 30); do cluster_is_up && break; sleep 0.5; done
cluster_is_up || { echo "!! cluster did not come up; see ${SWENLLY_LOGFILE}"; exit 1; }

echo "==> roles (db/roles/roles.sql)"
psql_super -d postgres -q -f db/roles/roles.sql

if [ "$WITH_TEST_ROLES" -eq 1 ]; then
  echo "==> test-only roles (db/roles/test-roles.sql)"
  psql_super -d postgres -q -f db/roles/test-roles.sql
fi

create_db_if_missing() {
  local name="$1"
  if [ "$(psql_super -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='${name}'")" != "1" ]; then
    echo "==> createdb ${name}"
    psql_super -d postgres -q -c "CREATE DATABASE \"${name}\" OWNER swenlly_owner ENCODING 'UTF8'"
  fi
  # The app/system/secrets roles must never be able to create objects in `public`.
  #
  # O-1 (`docs/review/35-red-team-drive-pass2.md`, R15-6 `docs/design/13-…md` Round 15): this
  # REVOKE-then-GRANT is what strips PUBLIC's default schema access on every database this
  # function creates or re-touches — a cluster built from scratch by this exact procedure produced
  # a Drive tier that could not read `storage_account_secrets` (`error: relation
  # "storage_accounts" does not exist` from `swenlly_secrets`'s own connection, because it lacked
  # USAGE on the schema `storage_accounts` lives in) until `swenlly_secrets` was added to the
  # USAGE line below, next to the other two roles it has always granted. `db/roles/roles.sql`
  # CANNOT be where this lives: it runs against the `postgres` database
  # (`psql_super -d postgres -f db/roles/roles.sql`, a few lines above), and `GRANT ... ON SCHEMA
  # public` is PER-DATABASE — a grant issued there would land on `postgres`'s own `public` schema,
  # not on `${name}`'s. This function is the one place that already runs `-d "${name}"`.
  psql_super -d "${name}" -q -c "REVOKE ALL ON SCHEMA public FROM PUBLIC;" \
                             -c "GRANT ALL ON SCHEMA public TO swenlly_owner;" \
                             -c "GRANT USAGE ON SCHEMA public TO swenlly_app, swenlly_system, swenlly_secrets, swenlly_assistant;" \
                             -c "GRANT CONNECT ON DATABASE \"${name}\" TO swenlly_app, swenlly_system, swenlly_secrets, swenlly_assistant;"
}

create_db_if_missing "${SWENLLY_DB}"
create_db_if_missing "${SWENLLY_TEST_TEMPLATE}"

echo "==> up. next: npm run db:migrate"
