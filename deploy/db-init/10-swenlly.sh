#!/bin/bash
# Runs ONCE, on the first start of an empty data volume (postgres image's initdb.d contract).
# Mirrors scripts/db-up.sh for a deployed cluster: the four roles from db/roles/roles.sql, a
# password for each (the image's pg_hba requires scram-sha-256 over TCP), the `swenlly` database
# owned by swenlly_owner, and the schema grants. db/roles/test-roles.sql is NEVER applied here.
set -euo pipefail
: "${MAILING_OWNER_PASSWORD:?}" "${MAILING_APP_PASSWORD:?}" "${MAILING_SYSTEM_PASSWORD:?}" "${MAILING_SECRETS_PASSWORD:?}"

psql=(psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --no-psqlrc -q)

"${psql[@]}" -d postgres -f /swenlly/roles.sql

"${psql[@]}" -d postgres \
  -v owner_pw="$MAILING_OWNER_PASSWORD" -v app_pw="$MAILING_APP_PASSWORD" \
  -v system_pw="$MAILING_SYSTEM_PASSWORD" -v secrets_pw="$MAILING_SECRETS_PASSWORD" \
  -v assistant_pw="${MAILING_ASSISTANT_PASSWORD:-$(openssl rand -hex 24)}" <<'SQL'
ALTER ROLE swenlly_owner   PASSWORD :'owner_pw';
ALTER ROLE swenlly_app     PASSWORD :'app_pw';
ALTER ROLE swenlly_system  PASSWORD :'system_pw';
ALTER ROLE swenlly_secrets PASSWORD :'secrets_pw';
-- FT-2 Phase 4: the assistant login. Optional: with no MAILING_ASSISTANT_PASSWORD it gets a random one nobody holds.
ALTER ROLE swenlly_assistant PASSWORD :'assistant_pw';
CREATE DATABASE swenlly OWNER swenlly_owner ENCODING 'UTF8';
SQL

"${psql[@]}" -d swenlly \
  -c "REVOKE ALL ON SCHEMA public FROM PUBLIC;" \
  -c "GRANT ALL ON SCHEMA public TO swenlly_owner;" \
  -c "GRANT USAGE ON SCHEMA public TO swenlly_app, swenlly_system, swenlly_secrets, swenlly_assistant;" \
  -c "GRANT CONNECT ON DATABASE swenlly TO swenlly_app, swenlly_system, swenlly_secrets, swenlly_assistant;"

echo "swenlly: roles, passwords, database and schema grants created"
