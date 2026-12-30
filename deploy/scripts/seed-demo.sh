#!/usr/bin/env bash
# Fills a DEMO server with a sample agency ("Pacific Home Care") and an admin portal login.
# Only for a server with no real agency data. Sends no email while seeding.
#
#   bash deploy/scripts/seed-demo.sh 'a-shared-demo-password'
#
# Every sample account uses that password. Run it once: the seed refuses an agency that
# already has caregivers. Dates are relative to the day it runs.
set -euo pipefail
cd "$(dirname "$0")/.."

PASSWORD=${1:-}
if [ "${#PASSWORD}" -lt 12 ]; then
  echo 'Give the demo password (at least 12 characters) as the first argument.' >&2
  exit 1
fi
DOMAIN=${DEMO_EMAIL_DOMAIN:-pacific.example.com}

echo '== Sample agency'
docker compose exec -T -e SEED_PASSWORD="$PASSWORD" api node dist/scripts/seed.js \
  --allow-production \
  --agency 'Pacific Home Care' \
  --owner "owner@${DOMAIN}" \
  --emails "{name}@${DOMAIN}"

echo '== Admin portal login'
docker compose exec -T -e OPERATOR_PASSWORD="$PASSWORD" api node dist/scripts/provision.js \
  operator --email "ops@${DOMAIN}" --name 'Parocare Support' ||
  echo "(ops@${DOMAIN} may already exist; it keeps its password.)"

echo
echo "Owners, admins and the admin portal login use a code emailed to their address at ${DOMAIN}."
echo 'If you cannot read mail there, seed with DEMO_EMAIL_DOMAIN set to a domain where you can.'
