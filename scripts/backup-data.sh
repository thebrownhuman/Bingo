#!/bin/sh
# Backs up the bingo-data Docker volume (one JSON file per player) to a
# timestamped tarball and keeps only the newest KEEP archives.
#
# Usage: scripts/backup-data.sh [backup_dir] [keep]
#   BACKUP_DIR (default ./backups), KEEP (default 14), VOLUME (default: auto)
#
# Cron example (daily 03:30, keep two weeks):
#   30 3 * * * cd /opt/bingo && ./scripts/backup-data.sh /var/backups/bingo 14 >> /var/log/bingo-backup.log 2>&1
#
# Restore (stop the stack first):
#   docker compose down
#   docker run --rm -v <project>_bingo-data:/data -v "$PWD/backups":/backup alpine \
#     sh -c 'rm -rf /data/* && tar -xzf /backup/bingo-data-YYYYmmdd-HHMMSS.tar.gz -C /data && chown -R 1000:1000 /data'
#   docker compose up -d
set -eu

BACKUP_DIR=${1:-${BACKUP_DIR:-./backups}}
KEEP=${2:-${KEEP:-14}}

cd "$(dirname "$0")/.."

# Compose prefixes volume names with the project name (default: directory name).
if [ -z "${VOLUME:-}" ]; then
  VOLUME=$(docker volume ls -q --filter label=com.docker.compose.volume=bingo-data | head -n1)
fi
if [ -z "$VOLUME" ]; then
  echo "error: no bingo-data volume found (set VOLUME=<name>)" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
BACKUP_DIR=$(cd "$BACKUP_DIR" && pwd)
STAMP=$(date +%Y%m%d-%H%M%S)
NAME="bingo-data-$STAMP.tar.gz"

# Read-only mount; the server keeps running (files are small and written atomically).
docker run --rm \
  -v "$VOLUME":/data:ro \
  -v "$BACKUP_DIR":/backup \
  alpine:3 tar -czf "/backup/$NAME" -C /data .

echo "backup: $BACKUP_DIR/$NAME"

# Retention: delete everything older than the newest $KEEP archives.
ls -1t "$BACKUP_DIR"/bingo-data-*.tar.gz 2>/dev/null | tail -n +"$((KEEP + 1))" | while IFS= read -r old; do
  rm -f -- "$old"
  echo "pruned: $old"
done
