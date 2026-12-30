#!/usr/bin/env bash
# Builds and (re)starts Parocare from the current checkout. Run from the repository root:
#   bash deploy/scripts/deploy.sh
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  echo 'deploy/.env is missing. Copy deploy/.env.example to deploy/.env and fill it in.' >&2
  exit 1
fi

# Reads one value from deploy/.env without running the file as shell code.
env_value() { sed -n "s/^$1=//p" .env | tail -1 | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"; }

if [ "${BUILD_LOCALLY:-0}" = 1 ]; then
  # One image at a time: parallel web builds each install every package, which exhausts
  # memory on small servers. The web apps share the install step.
  for service in api web admin site; do
    echo "== Building $service"
    docker compose --progress plain build "$service"
  done
else
  # Built by GitHub Actions (.github/workflows/images.yml) for this server's architecture.
  echo "== Pulling images (tag ${IMAGE_TAG:-latest})"
  if ! docker compose pull api web admin site; then
    echo 'Pulling failed. If the images are private, sign in once on this server:' >&2
    echo '  docker login ghcr.io -u <github-user>   (password: a token with read:packages)' >&2
    exit 1
  fi
fi

# The new version may not send mail that an older one should have cancelled. Its own API also
# refuses to start background work until this is clear, however it is started.
explain_stop() {
  [ "$?" != 0 ] || return 0
  cat >&2 <<'TEXT'

DEPLOY STOPPED before anything was upgraded, and the API is stopped.
If the counts above ask for a review, follow deploy/UPGRADE_STEP_2.md. Otherwise fix the error
above. Then run this script again. To go back to the version that was running, from deploy/:
  docker compose start api
(it also starts sending queued mail again)
TEXT
}
trap explain_stop EXIT
echo '== Stopping the API and checking the database'
# Long enough for an email being sent to finish.
docker compose stop -t 90 api
docker compose up -d --no-build --wait postgres
has_data=$(docker compose exec -T postgres psql -X -At -U paro_care -d paro_care \
  -c "SELECT to_regclass('public.users') IS NOT NULL" < /dev/null)
if [ "$has_data" = t ]; then
  bash scripts/backup.sh
fi
docker compose run --rm --no-deps -T api node dist/scripts/upgrade-check.js < /dev/null
trap - EXIT

docker compose up -d --no-build --remove-orphans
docker image prune -f >/dev/null

echo 'Waiting for the API to report ready...'
for _ in $(seq 1 60); do
  if [ "$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q api)")" = healthy ]; then
    BASE_DOMAIN=$(env_value BASE_DOMAIN)
    echo "Up: https://${BASE_DOMAIN}  https://app.${BASE_DOMAIN}  https://admin.${BASE_DOMAIN}  https://api.${BASE_DOMAIN}"
    exit 0
  fi
  sleep 2
done
echo 'The API did not become healthy. Check: docker compose logs api' >&2
exit 1
