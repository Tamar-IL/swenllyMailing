#!/usr/bin/env bash
# scripts/deploy/lib.sh — shared helpers for the Hetzner deploy scripts. Source it; do not run it.
#
# Everything here is host-side (the server's shell, with docker + the repo checkout). The
# container-side scripts (backup.sh, backup-loop.sh, backup-health.sh) are self-contained.
# No secret is ever echoed, put on a command line, or sourced into the shell: values are read
# out of the env files on demand with env_get, and secrets reach containers by file/stdin only.

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DEPLOY_DIR="$REPO_ROOT/deploy/hetzner"
STATE_DIR="$DEPLOY_DIR/.state"

die()  { printf '!! %s\n' "$*" >&2; exit 1; }
info() { printf '==> %s\n' "$*"; }
warn() { printf '!! WARNING: %s\n' "$*" >&2; }

# Validate and bind the environment name. Sets ENV_NAME, APP_ENV_FILE, COMPOSE_ENV_FILE.
use_env() {
  ENV_NAME="${1:-}"
  case "$ENV_NAME" in
    staging|production) ;;
    *) die "first argument must be 'staging' or 'production' (got '${ENV_NAME}')" ;;
  esac
  APP_ENV_FILE="$DEPLOY_DIR/env/$ENV_NAME.env"
  COMPOSE_ENV_FILE="$DEPLOY_DIR/env/$ENV_NAME.compose.env"
  [ -f "$APP_ENV_FILE" ]     || die "missing $APP_ENV_FILE (copy the .example and run scripts/deploy/gen-secrets.sh $ENV_NAME)"
  [ -f "$COMPOSE_ENV_FILE" ] || die "missing $COMPOSE_ENV_FILE (copy the .example and run scripts/deploy/gen-secrets.sh $ENV_NAME)"
}

# The one place the compose command line is built. -p isolates staging from production if both
# are ever run on one machine (they should not be); --project-directory makes the relative
# env_file/build/volume paths in the compose files resolve against deploy/hetzner.
dc() {
  docker compose -p "swenlly-$ENV_NAME" --project-directory "$DEPLOY_DIR" \
    --env-file "$COMPOSE_ENV_FILE" \
    -f "$DEPLOY_DIR/docker-compose.yml" -f "$DEPLOY_DIR/docker-compose.$ENV_NAME.yml" "$@"
}

# env_get FILE KEY -> value (first assignment wins; never evaluated by the shell).
env_get() {
  local file="$1" key="$2"
  sed -n "s/^${key}=//p" "$file" | head -n 1
}

# env_set FILE KEY VALUE — rewrite one assignment in place, keeping mode (the file is 0600).
env_set() {
  local file="$1" key="$2" value="$3" tmp
  tmp="$(mktemp "${file}.XXXXXX")"
  chmod --reference="$file" "$tmp"
  if grep -q "^${key}=" "$file"; then
    awk -v k="$key" -v v="$value" 'BEGIN{FS=OFS="="} $1==k && !done {print k "=" v; done=1; next} {print}' "$file" > "$tmp"
  else
    cat "$file" > "$tmp"; printf '%s=%s\n' "$key" "$value" >> "$tmp"
  fi
  mv "$tmp" "$file"
}

# url_password URL -> the password segment of postgres://user:PASS@host:port/db
url_password() {
  local rest="${1#*://}"; rest="${rest#*:}"; printf '%s' "${rest%%@*}"
}
url_host()   { local rest="${1#*@}"; rest="${rest%%[:/]*}"; printf '%s' "$rest"; }
url_dbname() { local rest="${1##*/}"; printf '%s' "${rest%%\?*}"; }

# Refuse to proceed while any value is still the `replace-me` placeholder. A live provider with a
# placeholder credential boots fine (the config schema only checks "present and non-empty") and
# then fails at runtime, which is the wrong time and place to find out.
assert_no_placeholders() {
  local file left
  for file in "$@"; do
    left="$( { grep '=replace-me' "$file" || true; } | sed 's/=replace-me.*//' | tr '\n' ' ')"
    [ -z "$left" ] || die "$file still has placeholder values for: ${left}(replace each 'replace-me' with a real value)"
  done
}

# Preflight shared by first-boot.sh and release.sh. Everything here is a local file/shape check;
# nothing talks to a provider.
preflight_env() {
  command -v docker >/dev/null || die "docker is not installed"
  docker compose version >/dev/null 2>&1 || die "the docker compose plugin is not installed"
  local f mode
  for f in "$APP_ENV_FILE" "$COMPOSE_ENV_FILE"; do
    mode="$(stat -c '%a' "$f")"
    [ "$mode" = "600" ] || [ "$mode" = "400" ] || die "$f must be mode 600 (is $mode): chmod 600 '$f'"
  done
  assert_no_placeholders "$APP_ENV_FILE" "$COMPOSE_ENV_FILE"

  local app_url sys_url sec_url db_name
  app_url="$(env_get "$APP_ENV_FILE" DATABASE_URL)"
  sys_url="$(env_get "$APP_ENV_FILE" DATABASE_SYSTEM_URL)"
  sec_url="$(env_get "$APP_ENV_FILE" DATABASE_SECRETS_URL)"
  db_name="$(env_get "$COMPOSE_ENV_FILE" DB_NAME)"
  for u in "$app_url" "$sys_url" "$sec_url"; do
    [ "$(url_host "$u")" = "postgres" ] || die "every role URL must use host 'postgres' (the compose service)"
    [ "$(url_dbname "$u")" = "$db_name" ] || die "role URL database '$(url_dbname "$u")' != DB_NAME '$db_name'"
    [[ "$(url_password "$u")" =~ ^[A-Za-z0-9]{16,}$ ]] || die "role URL passwords must be 16+ alphanumerics (gen-secrets.sh makes these)"
  done
  [[ "$(env_get "$COMPOSE_ENV_FILE" DB_OWNER_PASSWORD)" =~ ^[A-Za-z0-9]{16,}$ ]] || die "DB_OWNER_PASSWORD must be 16+ alphanumerics"
  [[ "$(env_get "$COMPOSE_ENV_FILE" POSTGRES_PASSWORD)" =~ ^[A-Za-z0-9]{16,}$ ]] || die "POSTGRES_PASSWORD must be 16+ alphanumerics"
  [ -z "$(env_get "$APP_ENV_FILE" DATABASE_OWNER_URL)" ] || die "DATABASE_OWNER_URL must be blank in $APP_ENV_FILE: only the migrate container may hold the owner credential"

  local base host
  base="$(env_get "$APP_ENV_FILE" APP_BASE_URL)"; host="${base#https://}"; host="${host%%/*}"
  [ "${base#https://}" != "$base" ] || die "APP_BASE_URL must be https:// (got $base)"
  [ "$host" = "$(env_get "$COMPOSE_ENV_FILE" APP_HOST)" ] || die "APP_HOST in $COMPOSE_ENV_FILE must equal the host of APP_BASE_URL ($host)"
  [ "$(env_get "$APP_ENV_FILE" NODE_ENV)" = "production" ] || die "NODE_ENV must be production in both environments"
  [ "$(env_get "$APP_ENV_FILE" PROVIDER_SCENARIO)" = "" ] || die "PROVIDER_SCENARIO must be empty"

  case "$(env_get "$COMPOSE_ENV_FILE" IMAGE_TAG)" in
    v0.0.0|'') die "IMAGE_TAG is still the example value: pass the release tag (release.sh $ENV_NAME <tag>)" ;;
  esac
}

# wait_healthy SERVICE [TIMEOUT_SECONDS] — block until the container's HEALTHCHECK reports healthy;
# returns 1 (never exits) on timeout so a caller can roll back.
wait_healthy() {
  local svc="$1" timeout="${2:-120}" waited=0 cid status
  while [ "$waited" -lt "$timeout" ]; do
    cid="$(dc ps -q "$svc" 2>/dev/null | head -n 1)"
    if [ -n "$cid" ]; then
      status="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$cid" 2>/dev/null || echo gone)"
      [ "$status" = "healthy" ] && { info "$svc is healthy"; return 0; }
      if [ "$status" = "gone" ]; then warn "$svc container disappeared"; return 1; fi
    fi
    sleep 3; waited=$((waited + 3))
  done
  dc logs --tail 40 "$svc" >&2 || true
  # return, not die: release.sh calls this inside `if ! ...` and must still get to its rollback.
  warn "$svc did not become healthy within ${timeout}s (logs above)"
  return 1
}

# psql_super — run psql as the cluster superuser INSIDE the postgres container over its local
# socket, SQL on stdin. (The official image trusts its own socket; reaching it already requires
# root on this host via docker.) Extra args are passed to psql.
psql_super() {
  dc exec -T postgres psql -U postgres -v ON_ERROR_STOP=1 -q "$@"
}

# public_health URL — GET /healthz through Caddy (TLS included), retrying while the certificate
# is issued. Prints the body on success.
public_health() {
  local url="$1" tries="${2:-18}" i body
  for i in $(seq 1 "$tries"); do
    if body="$(curl -fsS --max-time 8 "$url/healthz" 2>/dev/null)"; then
      printf '%s\n' "$body"; return 0
    fi
    sleep 10
  done
  return 1
}
