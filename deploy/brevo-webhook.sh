#!/usr/bin/env bash
# Tells Brevo to report deliveries, bounces and complaints to the site. Run once, after the site is up.
# Brevo's own screen may not offer a bearer token, so this uses its API. The key never leaves the server except to Brevo.
set -euo pipefail
cd "$(dirname "$0")"
get() { sed -n "s/^$1=//p" laiby.env; }
key=$(get BREVO_KEY); token=$(get BREVO_HOOK_TOKEN); site=$(get PUBLIC_URL)
[[ -n $key && -n $token && -n $site ]] || { echo "BREVO_KEY, BREVO_HOOK_TOKEN or PUBLIC_URL is empty in laiby.env"; exit 1; }
# The key goes in through a pipe, so it is not visible in the list of running programs.
api() { curl -sS --fail-with-body -K <(printf 'header = "api-key: %s"\n' "$key") -H 'content-type: application/json' "$@"; }
if api 'https://api.brevo.com/v3/webhooks?type=transactional' 2>/dev/null | grep -qF "$site/hooks/brevo"; then echo "Already connected. Nothing was changed."; exit 0; fi
printf '{"description":"Laiby","type":"transactional","url":"%s/hooks/brevo","events":["delivered","softBounce","hardBounce","spam","blocked","invalid","unsubscribed"],"auth":{"type":"bearer","token":"%s"}}' "$site" "$token" | api --data @- https://api.brevo.com/v3/webhooks
echo; echo "Connected: $site/hooks/brevo"
