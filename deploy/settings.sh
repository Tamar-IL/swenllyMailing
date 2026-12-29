#!/usr/bin/env bash
# Asks for the four settings that only you know, and writes them to laiby.env. Safe to run again.
set -euo pipefail
cd "$(dirname "$0")"; umask 077
[[ -e laiby.env ]] || { echo "laiby.env is missing. Run ./make-secrets.sh first."; exit 1; }
# ask NAME "question" pattern "what is wrong" [hidden]
ask() {
  local value
  while true; do
    if [[ ${5:-} ]]; then read -rsp "$2: " value; echo; else read -rp "$2: " value; fi
    value=${value//[[:space:]]/}
    if [[ $value =~ $3 ]]; then break; fi
    echo "  $4 Try again."
  done
  { grep -v "^$1=" laiby.env || true; echo "$1=$value"; } > laiby.env.new
  mv laiby.env.new laiby.env
}
ask AMAZON_KEY_ID "Access key ID (starts with AKIA)" '^AKIA[A-Z0-9]{16}$' "It is 20 characters and starts with AKIA."
ask AMAZON_SECRET "Secret access key (nothing is shown while you paste)" '^[A-Za-z0-9/+=]{40}$' "It is exactly 40 characters." hidden
ask AMAZON_ACCOUNT "Amazon account number (12 digits)" '^[0-9]{12}$' "It is 12 digits, without hyphens."
ask FOUNDER_EMAIL "The mail address you will sign in with" '^[^@,<>]+@[^@,<>]+\.[A-Za-z]{2,}$' "It is one mail address."
echo "Saved."
