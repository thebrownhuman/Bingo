#!/usr/bin/env bash
# Snapshot the bingo-data Docker volume to a verified .tgz and prune old ones.
# Runs as a docker-group user (no sudo). Works with the server running or stopped:
# the volume is mounted read-only in a throwaway container.
#
# Env:
#   COMPOSE_PROJECT  compose project name (default: bingo) -> volume ${COMPOSE_PROJECT}_bingo-data
#   BACKUP_DIR       where archives go (default: $HOME/backups/bingo)
#   BACKUP_KEEP      newest N archives to keep (default: 14)
#   BACKUP_IMAGE     image used for tar (default: ${COMPOSE_PROJECT}-server if present, else alpine:3)
#
# Cron: 30 3 * * * $HOME/apps/bingo/scripts/backup.sh
# Prints the archive path on stdout. Exits non-zero on any failure.
set -euo pipefail
umask 077
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'

PROJECT=${COMPOSE_PROJECT:-bingo}
VOLUME="${PROJECT}_bingo-data"
DIR=${BACKUP_DIR:-$HOME/backups/bingo}
KEEP=${BACKUP_KEEP:-14}
LOG="$DIR/backup.log"

case "$KEEP" in ''|*[!0-9]*|0) echo "BACKUP_KEEP must be a positive integer" >&2; exit 2;; esac

mkdir -p "$DIR"
STAMP=$(date +%Y%m%d-%H%M%S)
FINAL="$DIR/bingo-data-$STAMP.tgz"
PARTIAL="$FINAL.partial"
ok=0

log() { printf '%s %s file=%s size=%s players=%s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" "$2" "$3" "$4" >> "$LOG"; }

finish() {
  if [ "$ok" -ne 1 ]; then
    rm -f -- "$PARTIAL"
    log FAIL "$(basename "$FINAL")" - -
    echo "backup FAILED" >&2
  fi
}
trap finish EXIT

if ! docker volume inspect "$VOLUME" >/dev/null 2>&1; then
  echo "volume $VOLUME not found" >&2; exit 1
fi

IMAGE=${BACKUP_IMAGE:-}
if [ -z "$IMAGE" ]; then
  if docker image inspect "${PROJECT}-server" >/dev/null 2>&1; then IMAGE="${PROJECT}-server"; else IMAGE=alpine:3; fi
fi

# Stream the tar to the host so no bind mount or host-side permissions are involved.
docker run --rm -u 0 -v "$VOLUME":/data:ro --entrypoint tar "$IMAGE" \
  -czf - --exclude='*.tmp' -C /data . > "$PARTIAL"

gzip -t "$PARTIAL"
PLAYERS=$(gzip -dc "$PARTIAL" | tar -tf - | grep -cE '(^|/)players/[^/]+\.json$' || true)
if [ "$PLAYERS" -lt 1 ]; then
  echo "archive has no players/*.json" >&2; exit 1
fi

mv -- "$PARTIAL" "$FINAL"
ok=1
SIZE=$(wc -c < "$FINAL" | tr -d ' ')
log OK "$(basename "$FINAL")" "$SIZE" "$PLAYERS"

# Retention: only files matching the archive name pattern, newest KEEP stay.
mapfile -t ARCHIVES < <(
  for f in "$DIR"/bingo-data-*.tgz; do
    [ -e "$f" ] || continue
    [[ "$(basename "$f")" =~ ^bingo-data-[0-9]{8}-[0-9]{6}\.tgz$ ]] && printf '%s\n' "$f"
  done | sort
)
if [ "${#ARCHIVES[@]}" -gt "$KEEP" ]; then
  for f in "${ARCHIVES[@]:0:${#ARCHIVES[@]}-KEEP}"; do rm -f -- "$f"; done
fi

echo "$FINAL"
