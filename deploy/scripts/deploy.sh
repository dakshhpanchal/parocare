#!/usr/bin/env bash
# Builds and (re)starts Parocare from the current checkout. Run from the repository root:
#   bash deploy/scripts/deploy.sh
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  echo 'deploy/.env is missing. Copy deploy/.env.example to deploy/.env and fill it in.' >&2
  exit 1
fi

# A backup before every deploy, once the database exists.
if docker compose ps --status running --services 2>/dev/null | grep -qx postgres; then
  bash scripts/backup.sh
fi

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
  docker compose pull api web admin site
fi
docker compose up -d --no-build --remove-orphans
docker image prune -f >/dev/null

echo 'Waiting for the API to report ready...'
for _ in $(seq 1 60); do
  if [ "$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q api)")" = healthy ]; then
    set -a; . ./.env; set +a
    echo "Up: https://${BASE_DOMAIN}  https://app.${BASE_DOMAIN}  https://admin.${BASE_DOMAIN}  https://api.${BASE_DOMAIN}"
    exit 0
  fi
  sleep 2
done
echo 'The API did not become healthy. Check: docker compose logs api' >&2
exit 1
