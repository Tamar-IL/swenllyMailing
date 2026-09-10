#!/usr/bin/env bash
# scripts/boot-check.sh — start the real process in production mode and prove it serves the app.
#
# This is the "verify it actually runs" gate: `vite build` succeeding proves the bundle compiles,
# not that the API serves it, that the SPA fallback works, that `/api/**` stays JSON, or that a
# session cookie round-trips. Every one of those has broken silently before in some project.
#
#   PGHOST=/tmp/pgsock PGPORT=55432 bash scripts/boot-check.sh swenlly_boot_p38
#
# It leaves nothing running: the server is killed on exit, whatever the outcome.
set -uo pipefail

DB="${1:-swenlly_boot_p38}"
PGHOST="${PGHOST:-/tmp/pgsock}"
PGPORT="${PGPORT:-55432}"
PORT="${PORT:-$((20000 + RANDOM % 10000))}"  # N-8 (docs/review/29-critic-final.md): same derivation as ci-local.sh/ci.yml — a fixed default port collided across concurrent engineer worktrees in this shared sandbox (docs/lessons.md row 37's false-green incident)
BASE="http://127.0.0.1:${PORT}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG="$(mktemp)"
COOKIES="$(mktemp)"
FAILURES=0

pass() { printf '  ok    %s\n' "$1"; }
fail() { printf '  FAIL  %s\n' "$1"; FAILURES=$((FAILURES + 1)); }
check() { if [ "$1" = "$2" ]; then pass "$3"; else fail "$3 (expected $2, got $1)"; fi; }

stop_server() {
  if [ -n "${SERVER_PID:-}" ]; then
    kill "$SERVER_PID" 2>/dev/null
    wait "$SERVER_PID" 2>/dev/null
  fi
  # `npx` re-parents its actual command onto a process `$SERVER_PID` (npx's own pid) is never the
  # direct parent of by the time this runs, so killing only `$SERVER_PID` left the real server —
  # the one holding the listening socket — running after this script exited, the opposite of the
  # "leaves nothing running" promise above. Matched on THIS run's own absolute main.ts path, so it
  # can never reach a process another worktree (a different absolute path) started.
  pkill -f "$ROOT/apps/api/src/main.ts" 2>/dev/null
  SERVER_PID=""
}

cleanup() {
  stop_server
  rm -f "$COOKIES"
}
trap cleanup EXIT

# $1 = role, $2 = database name to connect to (may not exist)
url() { printf 'postgres://%s@/%s?host=%s&port=%s' "$1" "$2" "$PGHOST" "$PGPORT"; }

# $1 = DATABASE_URL, $2 = DATABASE_SYSTEM_URL. Starts the real process in production mode and
# leaves it running as $SERVER_PID; the caller waits for whatever signal ("listening" vs
# "/healthz answers") fits its own check.
#
# NODE_ENV=production is the point: the config schema rejects PROVIDER_SCENARIO, refuses a
# development SESSION_SECRET and refuses the default INBOUND and DELIVERY webhook path secrets,
# so a boot that reaches "listening" has passed every fail-fast rule in §7.2. The providers stay
# fake — the switches are independent, and nothing here should be able to send mail.
start_server() {
  env -i \
    PATH="$PATH" HOME="$HOME" \
    NODE_ENV=production \
    ROLE=web \
    PORT="$PORT" \
    LOG_LEVEL=info \
    APP_BASE_URL="$BASE" \
    PLATFORM_MAIL_DOMAIN=mg.swenlly.test \
    DATABASE_URL="$1" \
    DATABASE_SYSTEM_URL="$2" \
    SESSION_SECRET=boot-check-session-secret-not-a-real-one \
    INBOUND_WEBHOOK_PATH_SECRET=boot-check-inbound-path-secret \
    DELIVERY_WEBHOOK_PATH_SECRET=boot-check-delivery-path-secret \
    npx tsx "$ROOT/apps/api/src/main.ts" > "$LOG" 2>&1 &
  SERVER_PID=$!
}

# ------------------------------------------------------------------------------------------------
# Phase 0 (S-7, critic `docs/review/25-critic.md`) — MAKE THE GATE FAIL FIRST.
#
# `/healthz` used to answer from the HTTP layer alone: a process whose database did not exist
# still booted, listened, and reported healthy — 18 of 23 checks below passed against nothing.
# CLAUDE.md §3: "a gate that has never been observed to fail has not been tested." So before any
# real check runs, point the server at a database that DOES NOT EXIST and prove `/healthz` itself
# answers 503 — not "the process never came up" (a different, weaker fact), but a genuine health
# check catching a genuinely broken datastore.
# ------------------------------------------------------------------------------------------------
printf 'phase 0: /healthz must fail against a missing database\n'
MISSING_DB="${DB}_missing_$$"
start_server "$(url swenlly_app "$MISSING_DB")" "$(url swenlly_system "$MISSING_DB")"

# The process must still come up and LISTEN — connecting is lazy (node-postgres), so "the database
# does not exist" must be a 503 from a live process, not a boot crash. Poll for ANY response code.
for _ in $(seq 1 100); do
  CODE="$(curl -s -o /dev/null -w '%{http_code}' "$BASE/healthz" 2>/dev/null)"
  if [ -n "$CODE" ] && [ "$CODE" != "000" ]; then break; fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    printf 'the process exited before listening (against a missing database):\n'; cat "$LOG"; exit 1
  fi
  sleep 0.3
done
check "$CODE" 503 "GET /healthz against a nonexistent database is 503 (the gate can be seen to fail)"
stop_server

# ------------------------------------------------------------------------------------------------
# Phase 1 — the real checks, against the real, migrated, seeded database.
# ------------------------------------------------------------------------------------------------
start_server "$(url swenlly_app "$DB")" "$(url swenlly_system "$DB")"

printf 'waiting for %s …\n' "$BASE"
for _ in $(seq 1 100); do
  if curl -fsS "$BASE/healthz" > /dev/null 2>&1; then break; fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    printf 'the process exited before listening:\n'; cat "$LOG"; exit 1
  fi
  sleep 0.3
done

printf '\nboot log:\n'; sed 's/^/  /' "$LOG"
printf '\nchecks:\n'

check "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/healthz")" 200 "GET /healthz"

# 0. AppSec M-1 — the security response headers are actually on the wire, not merely configured.
#    Checked on `/` (the document a browser actually renders) so this is the real risk surface,
#    not just any JSON endpoint.
HEADERS="$(curl -s -D - -o /dev/null "$BASE/")"
header_has() { printf '%s' "$HEADERS" | tr -d '\r' | grep -qi "^$1:.*$2"; }
if header_has 'content-security-policy' "default-src 'self'"; then pass "CSP: default-src 'self'"; else fail "CSP missing default-src 'self'"; fi
if header_has 'content-security-policy' "script-src 'self'"; then pass "CSP: script-src 'self' (no unsafe-inline)"; else fail "CSP missing a strict script-src"; fi
case "$HEADERS" in *[Ss]cript-[Ss]rc*unsafe-inline*) fail "CSP script-src carries unsafe-inline";; esac
case "$HEADERS" in *[Ss]cript-[Ss]rc*unsafe-eval*) fail "CSP script-src carries unsafe-eval";; esac
if header_has 'content-security-policy' "frame-ancestors 'none'"; then pass "CSP: frame-ancestors 'none'"; else fail "CSP missing frame-ancestors 'none'"; fi
if header_has 'x-frame-options' 'DENY'; then pass 'X-Frame-Options: DENY'; else fail 'X-Frame-Options is not DENY'; fi
if header_has 'x-content-type-options' 'nosniff'; then pass 'X-Content-Type-Options: nosniff'; else fail 'X-Content-Type-Options missing'; fi
if header_has 'referrer-policy' 'no-referrer'; then pass 'Referrer-Policy: no-referrer'; else fail 'Referrer-Policy missing'; fi
# This run is over plain http (APP_BASE_URL below is http://…): HSTS must be ABSENT, not just
# unchecked — sending it here would be the exact lie `isSecureOrigin`-gating exists to prevent.
if header_has 'strict-transport-security' '.'; then fail 'Strict-Transport-Security sent over a non-https origin'; else pass 'no HSTS over http, as isSecureOrigin(config) requires'; fi

# 0b. The CSP above has no `unsafe-inline` for scripts, which is only safe because the build
#     carries none — assert that against the ACTUAL BUILT FILE being served, not the source, so a
#     future change that reintroduces an inline <script> (a new build step, a plugin, a stray
#     analytics snippet) fails this gate instead of silently breaking under the policy in a real
#     browser. A tag with a `src=` attribute is a reference, not inline content; anything else
#     opening a `<script` tag is inline and must not exist.
WEB_INDEX="$ROOT/apps/web/dist/index.html"
if [ -f "$WEB_INDEX" ]; then
  INLINE_SCRIPTS="$(grep -o '<script[^>]*>' "$WEB_INDEX" | grep -v 'src=' || true)"
  if [ -z "$INLINE_SCRIPTS" ]; then
    pass 'the built index.html has no inline <script> (CSP script-src has nothing to allow beyond self)'
  else
    fail "the built index.html carries an inline <script>, which the CSP above will block: $INLINE_SCRIPTS"
  fi
else
  fail "$WEB_INDEX not found — run npm run web:build before the boot check"
fi

# 1. The SPA is served, and it is the RTL Hebrew document, not a directory listing.
HTML="$(curl -s "$BASE/")"
check "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/")" 200 "GET / serves the dashboard"
case "$HTML" in *'dir="rtl"'*) pass 'the document is dir="rtl" lang="he"';; *) fail 'the served HTML is not the RTL document';; esac
case "$HTML" in *'/assets/index-'*) pass 'the built bundle is referenced';; *) fail 'no built asset in the HTML';; esac
# Visual §13.5(a) / §12.6: no third-party host may appear in what we serve.
case "$HTML" in *fonts.googleapis.com*|*fonts.gstatic.com*|*cdn.*) fail 'the served HTML references a CDN';; *) pass 'no CDN or webfont host in the served HTML';; esac

# 2. A client route refreshes to the app, not to a 404 (the SPA fallback).
check "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/subscribers")" 200 "GET /subscribers falls back to the app"

# 3. …but an unknown API path stays a JSON 404. A catch-all that answered index.html here is how
#    a frontend typo becomes an afternoon.
check "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/nope")" 404 "GET /api/nope is a JSON 404"
case "$(curl -s "$BASE/api/nope")" in *'"not_found"'*) pass 'and its body is JSON';; *) fail 'the API 404 is not JSON';; esac

# 4. The API is live and refuses an anonymous caller.
check "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/home")" 401 "GET /api/home without a session is 401"

# 5. CSRF is enforced on a state-changing request.
check "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' \
  -d '{"email":"a@b.example","password":"x"}' "$BASE/api/auth/login")" 403 "POST without the CSRF header is 403"

# 6. A real sign-in, with the real seeded owner, and the cookie round-trips.
LOGIN_CODE="$(curl -s -o /dev/null -w '%{http_code}' -c "$COOKIES" -X POST \
  -H 'content-type: application/json' -H 'x-swenlly-csrf: bootstrap' \
  -d '{"email":"owner@example.com","password":"swenlly-dev-password"}' "$BASE/api/auth/login")"
check "$LOGIN_CODE" 200 "POST /api/auth/login with the seeded owner"
ME="$(curl -s -b "$COOKIES" "$BASE/api/auth/me")"
case "$ME" in *'cust-shop+subscribe@mg.swenlly.test'*) pass "GET /api/auth/me returns the tenant's subscribe address";; *) fail "auth/me did not carry the subscribe address: $ME";; esac
HOME_JSON="$(curl -s -b "$COOKIES" "$BASE/api/home")"
case "$HOME_JSON" in *'"active":2'*) pass 'GET /api/home counts the two seeded ACTIVE subscribers';; *) fail "home counters unexpected: $HOME_JSON";; esac

# 7. C2 — the file-upload write path, with the seeded owner's real session and the real CSRF
#    token /api/auth/me handed back (not the pre-session "bootstrap" value §5 accepts). Proves the
#    multipart route is wired end to end against the real process, not just under `node --test`,
#    and that the response carries the two-button block: a real `+file-<token>@` request address
#    (Button B, which never depends on any external provider) at minimum.
CSRF="$(printf '%s' "$ME" | sed -n 's/.*"csrfToken":"\([^"]*\)".*/\1/p')"
UPLOAD_FILE="$(mktemp --suffix=.pdf)"
printf 'boot-check upload bytes' > "$UPLOAD_FILE"
UPLOAD_JSON="$(curl -s -b "$COOKIES" -H "x-swenlly-csrf: $CSRF" \
  -F "file=@${UPLOAD_FILE};filename=boot-check.pdf;type=application/pdf" "$BASE/api/files")"
rm -f "$UPLOAD_FILE"
case "$UPLOAD_JSON" in
  *'"name":"boot-check.pdf"'*) pass 'POST /api/files (multipart) stores the upload';;
  *) fail "upload did not return the file: $UPLOAD_JSON";;
esac
case "$UPLOAD_JSON" in
  *'"address":"cust-shop+file-'*) pass 'and returns the two-button block (Button B'"'"'s request address)';;
  *) fail "upload response carried no request address: $UPLOAD_JSON";;
esac

printf '\n'
if [ "$FAILURES" -eq 0 ]; then printf 'boot check: all checks passed\n'; else printf 'boot check: %s FAILED\n' "$FAILURES"; fi
exit "$FAILURES"
