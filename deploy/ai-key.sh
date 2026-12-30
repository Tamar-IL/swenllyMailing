#!/usr/bin/env bash
# Asks for the OpenAI key and puts it in laiby.env, so Laiby really writes. Nothing is shown while you paste. Safe to run again.
set -euo pipefail
cd "$(dirname "$0")"; umask 077
[[ -e laiby.env ]] || { echo "laiby.env is missing. Run ./make-secrets.sh first."; exit 1; }
while true; do
  read -rsp "OpenAI key (nothing is shown while you paste): " key; echo
  key=${key//[[:space:]]/}
  if [[ $key =~ ^sk-[A-Za-z0-9_-]{20,}$ ]]; then break; fi
  echo "  It starts with sk- and is longer. Try again."
done
{ grep -v "^OPENAI_KEY=" laiby.env || true; echo "OPENAI_KEY=$key"; } > laiby.env.new
grep -q "^LAIBY_DAILY_USD=" laiby.env.new || echo "LAIBY_DAILY_USD=5" >> laiby.env.new
mv laiby.env.new laiby.env
echo "Saved."
