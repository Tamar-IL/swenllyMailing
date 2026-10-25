#!/usr/bin/env bash
# Shared environment for the local PostgreSQL 16 cluster.
# NO DOCKER: the architecture (§0.2, §7.4) forbids a container in the inner loop, so the dev/test
# database is a plain `pg_ctl`-managed cluster on a private socket directory.
#
# Every value is overridable so CI can point at its own paths.

PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
SWENLLY_PGDATA="${SWENLLY_PGDATA:-/var/lib/pgtest}"
SWENLLY_PGPORT="${SWENLLY_PGPORT:-55432}"
# Must stay short: a unix socket path over 107 bytes is rejected by the kernel, so this
# deliberately does NOT live under the repo or a scratch dir.
SWENLLY_PGSOCK="${SWENLLY_PGSOCK:-/tmp/pgsock}"
SWENLLY_PGSUPERUSER="${SWENLLY_PGSUPERUSER:-postgres}"
SWENLLY_DB="${SWENLLY_DB:-swenlly}"
SWENLLY_TEST_TEMPLATE="${SWENLLY_TEST_TEMPLATE:-swenlly_test_template}"
SWENLLY_LOGFILE="${SWENLLY_LOGFILE:-${SWENLLY_PGDATA}/server.log}"

export PGBIN SWENLLY_PGDATA SWENLLY_PGPORT SWENLLY_PGSOCK SWENLLY_PGSUPERUSER \
       SWENLLY_DB SWENLLY_TEST_TEMPLATE SWENLLY_LOGFILE

# initdb and postgres refuse to run as root, so everything server-side runs as the unprivileged
# `postgres` OS user. When the script is already running as that user, drop the `su`.
as_postgres() {
  if [ "$(id -un)" = "${SWENLLY_PGSUPERUSER}" ]; then
    bash -lc "$1"
  else
    su "${SWENLLY_PGSUPERUSER}" -s /bin/bash -c "$1"
  fi
}

psql_super() {
  PGHOST="${SWENLLY_PGSOCK}" PGPORT="${SWENLLY_PGPORT}" PGUSER="${SWENLLY_PGSUPERUSER}" \
    "${PGBIN}/psql" -v ON_ERROR_STOP=1 "$@"
}

cluster_is_up() {
  "${PGBIN}/pg_isready" -h "${SWENLLY_PGSOCK}" -p "${SWENLLY_PGPORT}" -q 2>/dev/null
}
