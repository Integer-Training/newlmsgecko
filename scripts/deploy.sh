#!/bin/bash
# Gecko Programmes droplet deploy (docs/REPLICATION.md Phase 3 item 2, issue K5).
#
# On the droplet, /root/deploy.sh is a one-liner:  exec /opt/geckolms/scripts/deploy.sh "$@"
# Run it detached so an SSH drop cannot kill it:
#   nohup /root/deploy.sh > /root/deploy.log 2>&1 &
# Success marker: "=== COMPLETE". Failure: grep -E 'failed to solve|exited with code [1-9]|=== ABORT'
# (do NOT grep "ERROR:" — the dashboard Dockerfile echoes a literal guard string).
#
# 4 GB droplet (D13): images are built one at a time (api -> dashboard -> jobs), never in parallel
# (COMPOSE_PARALLEL_LIMIT=1), and only one deploy may run at a time (flock below).
#
# Migrations run in the one-shot `migrate` service, which uses the pearl-api:local image, so the api image is built first
# and migrate is run BEFORE anything is recreated: if it exits non-zero the deploy aborts with the old containers still serving.
#
# The whole body is one function, called on the last line together with `exit`: bash parses the function completely
# before running it, so the `git pull` below can safely rewrite this very file mid-deploy.
set -euo pipefail

main() {
export COMPOSE_PARALLEL_LIMIT=1

APP_DIR="${APP_DIR:-/opt/geckolms}"
COMPOSE_FILE="docker-compose.deploy.yaml"
LOCK_FILE="/var/lock/geckolms-deploy.lock"

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "=== ABORT $(date -u): another deploy is already running (lock $LOCK_FILE) ==="
  exit 1
fi

cd "$APP_DIR"
echo "=== START $(date -u) ==="
git pull --ff-only
echo "deployed commit: $(git rev-parse HEAD)"

docker compose -f "$COMPOSE_FILE" build api
docker compose -f "$COMPOSE_FILE" build dashboard
docker compose -f "$COMPOSE_FILE" build jobs

# Pre-flight migration (needs the freshly built pearl-api:local). Nothing is recreated until this succeeds.
migrate_rc=0
docker compose -f "$COMPOSE_FILE" run --rm --no-deps -T migrate || migrate_rc=$?
if [ "$migrate_rc" -ne 0 ]; then
  echo "=== ABORT $(date -u): migrate exited $migrate_rc; old containers left running (output above) ==="
  exit 1
fi

up_rc=0
docker compose -f "$COMPOSE_FILE" up -d --build || up_rc=$?

# `up -d` re-runs the (idempotent) migrate service as a dependency: double-check it finished cleanly.
migrate_exit=$(docker inspect -f '{{.State.ExitCode}}' pearl-migrate 2>/dev/null || echo missing)
if [ "$migrate_exit" != "0" ]; then
  docker compose -f "$COMPOSE_FILE" logs migrate || true
  echo "=== ABORT $(date -u): pearl-migrate exit code $migrate_exit ==="
  exit 1
fi
if [ "$up_rc" -ne 0 ]; then
  echo "=== ABORT $(date -u): docker compose up exited $up_rc ==="
  exit 1
fi

docker compose -f "$COMPOSE_FILE" ps -a
echo "=== COMPLETE $(date -u) ==="
}

main "$@"; exit
