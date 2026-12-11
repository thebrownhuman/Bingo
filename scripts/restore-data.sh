#!/usr/bin/env bash
# Restore the bingo-data volume from a backup archive, replacing its contents.
#
# Usage: scripts/restore-data.sh <archive.tgz> --yes
# Env: VOLUME, COMPOSE_PROJECT (default bingo), BACKUP_DIR, BACKUP_IMAGE as in backup-data.sh;
#      HEALTH_TIMEOUT seconds to wait for the server to be healthy (default 120).
#
# Steps: validate archive -> safety backup of current data -> docker compose stop
# -> replace volume contents, chown 1000:1000 -> compose up -> wait healthy.
set -euo pipefail
umask 077
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'

HERE=$(cd "$(dirname "$0")" && pwd)

ARCHIVE=""; YES=0
for a in "$@"; do
  case "$a" in
    --yes) YES=1;;
    -*) echo "unknown option $a" >&2; exit 2;;
    *) [ -z "$ARCHIVE" ] && ARCHIVE=$a || { echo "only one archive allowed" >&2; exit 2; };;
  esac
done
if [ -z "$ARCHIVE" ] || [ "$YES" -ne 1 ]; then
  echo "usage: $0 <archive.tgz> --yes   (replaces ALL current player data)" >&2
  exit 2
fi
[ -f "$ARCHIVE" ] || { echo "archive not found: $ARCHIVE" >&2; exit 1; }
ARCHIVE="$(cd "$(dirname "$ARCHIVE")" && pwd)/$(basename "$ARCHIVE")"
cd "$HERE/.."
# Hold the archive open: if retention unlinks it later, the open fd still reads it.
exec 3< "$ARCHIVE"

PROJECT=${COMPOSE_PROJECT:-bingo}
VOLUME=${VOLUME:-}
if [ -z "$VOLUME" ]; then
  if docker volume inspect "${PROJECT}_bingo-data" >/dev/null 2>&1; then
    VOLUME="${PROJECT}_bingo-data"
  else
    VOLUME=$(docker volume ls -q --filter label=com.docker.compose.volume=bingo-data | head -n1)
  fi
fi
[ -n "$VOLUME" ] || { echo "no bingo-data volume found (set VOLUME=<name>)" >&2; exit 1; }
# Use the compose project the volume belongs to, if it says so.
LBL=$(docker volume inspect -f '{{index .Labels "com.docker.compose.project"}}' "$VOLUME" 2>/dev/null || true)
[ -n "$LBL" ] && PROJECT=$LBL
export VOLUME
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-120}
DC=(docker compose -p "$PROJECT")

# 1. Validate
gzip -t "$ARCHIVE" || { echo "archive is not a valid gzip: $ARCHIVE" >&2; exit 1; }
LIST=$(gzip -dc "$ARCHIVE" | tar -tf -) || { echo "archive is not a valid tar" >&2; exit 1; }
if printf '%s\n' "$LIST" | grep -qE '(^/|(^|/)\.\.(/|$))'; then
  echo "archive has absolute or parent paths, refusing" >&2; exit 1
fi
# Extraction runs as root: only regular files and directories are allowed.
# (No grep -q: exiting early could SIGPIPE tar, and pipefail would hide the match.)
if gzip -dc "$ARCHIVE" | tar -tvf - | grep -vE '^[-d]' >/dev/null; then
  echo "archive has links or special files, refusing" >&2; exit 1
fi
N=$(printf '%s\n' "$LIST" | grep -cE '(^|/)players/[^/]+\.json$' || true)
[ "$N" -ge 1 ] || { echo "archive has no players/*.json, refusing" >&2; exit 1; }
echo "archive ok: $N player files"

IMAGE=${BACKUP_IMAGE:-}
if [ -z "$IMAGE" ]; then
  if docker image inspect "${PROJECT}-server" >/dev/null 2>&1; then IMAGE="${PROJECT}-server"; else IMAGE=alpine:3; fi
fi

SAFETY=""
rollback_help() {
  rc=$?
  [ "$rc" -eq 0 ] && return
  echo >&2
  echo "RESTORE FAILED (exit $rc). Data may be partly restored; the stack may be stopped." >&2
  if [ -n "$SAFETY" ]; then
    echo "Pre-restore safety backup: $SAFETY" >&2
    echo "To roll back:" >&2
    echo "  $0 \"$SAFETY\" --yes" >&2
  else
    echo "No safety backup was made; current data is untouched unless the stack was stopped." >&2
  fi
  echo "To just start the stack again:  docker compose -p $PROJECT up -d" >&2
}
trap rollback_help EXIT

# 2. Safety backup (reuse backup-data.sh)
# Safety backup goes in its own dir so retention can never delete the archive being restored.
SAFETY=$(ALLOW_EMPTY=1 BACKUP_DIR="${BACKUP_DIR:-$HOME/backups/bingo}/pre-restore" KEEP=5 "$HERE/backup-data.sh" | tail -n 1)
echo "safety backup: $SAFETY"

# 3. Stop (keeps network and volume)
"${DC[@]}" stop

# 4. Replace contents
docker run --rm -i -u 0 -v "$VOLUME":/data --entrypoint sh "$IMAGE" -c \
  'find /data -mindepth 1 -maxdepth 1 -exec rm -rf {} + && tar -xzf - -C /data && chown -R 1000:1000 /data' <&3
echo "volume restored"

# 5. Start and wait for health
"${DC[@]}" up -d --no-build
mapfile -t CIDS < <("${DC[@]}" ps -q)
[ "${#CIDS[@]}" -gt 0 ] || { echo "no containers found after start" >&2; exit 1; }
end=$((SECONDS + HEALTH_TIMEOUT))
while :; do
  bad=""
  for c in "${CIDS[@]}"; do
    st=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$c" 2>/dev/null || echo unknown)
    case "$st" in healthy|running) ;; *) bad="$(docker inspect -f '{{.Name}}' "$c" 2>/dev/null) ($st)";; esac
  done
  [ -z "$bad" ] && break
  [ "$SECONDS" -ge "$end" ] && { echo "not healthy after ${HEALTH_TIMEOUT}s: $bad" >&2; exit 1; }
  sleep 2
done
echo "restore complete, all services healthy"
