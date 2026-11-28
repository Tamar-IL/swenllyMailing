#!/usr/bin/env bash
# scripts/deploy/check.sh — everything about deploy/hetzner that can be proven WITHOUT a server:
#
#   1  bash -n on every deploy script; shellcheck when installed (CI installs it)
#   2  apps/api/test/unit/deploy-env.test.ts: env examples vs config.ts, ${VAR} references vs the
#      compose env example, the db-up.sh GRANT mirror, header non-duplication, ...
#   3  `docker compose config` for BOTH environments, on a throwaway COPY of deploy/hetzner with
#      the examples as env files (the real env/*.env are never read or written), then structural
#      assertions on the resolved model: only caddy publishes ports (80/443); web/worker receive
#      no postgres/owner/backup secret and a BLANK DATABASE_OWNER_URL; migrate is the only
#      service holding the owner URL; postgres sits on the internal network alone.
#   4  with a reachable docker daemon only: `caddy validate` and `docker build` of the backup
#      image. Without a daemon these two print SKIPPED (not "ok") so a green run says what it was.
#
# Exit non-zero on the first failure. Run by CI (.github/workflows/ci.yml, job deploy-config) and
# by hand: `bash scripts/deploy/check.sh`.
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT="$PWD"

pass() { printf '  ok       %s\n' "$1"; }
skip() { printf '  SKIPPED  %s\n' "$1"; }
fail() { printf '  FAIL     %s\n' "$1" >&2; exit 1; }

echo "1/4 shell syntax"
for f in scripts/deploy/*.sh; do bash -n "$f" || fail "bash -n $f"; done
pass "bash -n: $(ls scripts/deploy/*.sh | wc -l) scripts"
if command -v shellcheck >/dev/null; then
  shellcheck -x -S warning scripts/deploy/*.sh || fail "shellcheck"
  pass "shellcheck"
else
  skip "shellcheck is not installed here (CI installs it)"
fi

echo "2/4 unit checks (env examples, compose references, mirrors)"
npx tsx --test apps/api/test/unit/deploy-env.test.ts >/dev/null || { npx tsx --test apps/api/test/unit/deploy-env.test.ts | tail -40; fail "deploy-env.test.ts"; }
pass "deploy-env.test.ts"

echo "3/4 docker compose config, both environments"
command -v docker >/dev/null && docker compose version >/dev/null 2>&1 || { skip "docker compose is not installed"; exit 0; }
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/deploy"; cp -r deploy/hetzner "$TMP/deploy/hetzner"; ln -s "$ROOT/scripts" "$TMP/scripts"
rm -f "$TMP"/deploy/hetzner/env/*.env   # never carry a real env file into the copy
for env in staging production; do
  cp "$TMP/deploy/hetzner/env/$env.env.example" "$TMP/deploy/hetzner/env/$env.env"
  cp "$TMP/deploy/hetzner/env/$env.compose.env.example" "$TMP/deploy/hetzner/env/$env.compose.env"
  out="$TMP/$env.json"
  docker compose -p "swenlly-$env" --project-directory "$TMP/deploy/hetzner" \
    --env-file "$TMP/deploy/hetzner/env/$env.compose.env" \
    -f "$TMP/deploy/hetzner/docker-compose.yml" -f "$TMP/deploy/hetzner/docker-compose.$env.yml" \
    config --format json > "$out" || fail "docker compose config ($env)"
  node scripts/deploy/check-compose-model.mjs "$out" "$env" || fail "compose model assertions ($env)"
  pass "compose config + model assertions ($env)"
done

echo "4/4 daemon-backed checks"
if docker info >/dev/null 2>&1; then
  docker run --rm -e APP_HOST=staging.swenlly.com -e ACME_EMAIL=ops@example.com \
    -v "$ROOT/deploy/hetzner/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2.10-alpine \
    caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || fail "caddy validate"
  pass "caddy validate"
  docker build -q -t swenlly-backup:check deploy/hetzner/backup >/dev/null || fail "docker build backup image"
  pass "backup image builds"
else
  skip "no docker daemon: caddy validate and the backup image build were NOT run"
fi
echo "deploy check: done"
