#!/usr/bin/env bash
# One-command deploy to the NUC (or any docker host reachable over ssh), with
# automatic rollback. Run from the dev machine (Git Bash on Windows, or Linux/macOS).
#
# Usage:
#   scripts/deploy.sh [git-ref] [--force] [--dry-run]
#   scripts/deploy.sh --rollback [--dry-run]
#
#   git-ref     commit/branch/tag to ship; must already be on origin (default origin/main)
#   --force     deploy even if the live-games check sees recent players
#   --dry-run   print every step; only read-only checks run on the host, nothing changes
#   --rollback  put the previous version (APP_DIR-prev + :prev images) back
#
# Environment (all optional):
#   DEPLOY_HOST      ssh host (default homelab); "local" runs the remote half on this
#                    machine instead of over ssh (for testing)
#   APP_DIR          app dir on the host (default ~/apps/bingo)
#   COMPOSE_PROJECT  compose project name (default bingo)
#   PORT             host port the client publishes (default 4011)
#   PUBLIC_URL       public URL checked after deploy (default https://bingo.shivanshmishra.in/bingo/,
#                    empty = skip)
#   BACKUP_DIR       backup dir on the host (default ~/backups/bingo)
#   LIVE_WINDOW      how far back socket.io traffic counts as "live" (default 10m)
#   HEALTH_TRIES     health check attempts, 3 s apart (default 30)
#   MIN_FREE_MB      free disk required on the host (default 2048)
set -euo pipefail

REF=origin/main
FORCE=0
DRY=0
ROLLBACK=0
for arg in "$@"; do
  case $arg in
    --force) FORCE=1 ;;
    --dry-run) DRY=1 ;;
    --rollback) ROLLBACK=1 ;;
    -h|--help) sed -n '2,/^set -e/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "unknown option: $arg" >&2; exit 2 ;;
    *) REF=$arg ;;
  esac
done

DEPLOY_HOST=${DEPLOY_HOST:-homelab}
APP_DIR=${APP_DIR:-'~/apps/bingo'}
HERE=$(cd "$(dirname "$0")" && pwd)
cd "$HERE/.."

# Run a command string on the host (stdin passes through).
rsh() {
  if [ "$DEPLOY_HOST" = local ]; then
    bash -c "$1"
  else
    ssh -o BatchMode=yes "$DEPLOY_HOST" "$1"
  fi
}

# Remote-side prologue: expand a leading ~ in APP_DIR (it was sent quoted).
PRO="APP_DIR=$(printf %q "$APP_DIR"); case \$APP_DIR in '~'*) APP_DIR=\$HOME\${APP_DIR#'~'};; esac; APP_DIR=\${APP_DIR%/}"

# Settings forwarded to the remote half.
ENVS=""
for v in APP_DIR COMPOSE_PROJECT PORT BACKUP_DIR LIVE_WINDOW HEALTH_TRIES MIN_FREE_MB; do
  if [ -n "${!v+x}" ]; then ENVS="$ENVS $v=$(printf %q "${!v}")"; fi
done
if [ -n "${PUBLIC_URL+x}" ]; then ENVS="$ENVS PUBLIC_URL=$(printf %q "$PUBLIC_URL")"; fi

REMOTE_ARGS=""
[ "$FORCE" = 1 ] && REMOTE_ARGS="$REMOTE_ARGS --force"
[ "$DRY" = 1 ] && REMOTE_ARGS="$REMOTE_ARGS --dry-run"

run_remote() { # args...: run deploy-remote.sh on the host, script sent over stdin
  rsh "$PRO; export$ENVS; bash -s -- $*" < "$HERE/deploy-remote.sh"
}

echo "host: $DEPLOY_HOST   app dir: $APP_DIR"

if [ "$ROLLBACK" = 1 ]; then
  echo "action: roll back to the previous version"
  # shellcheck disable=SC2086
  run_remote --rollback $REMOTE_ARGS
  exit
fi

git fetch origin --quiet
SHA=$(git rev-parse --verify --quiet "$REF^{commit}") || { echo "error: cannot resolve '$REF'" >&2; exit 1; }
if [ -z "$(git for-each-ref --count=1 --contains "$SHA" refs/remotes/origin)" ]; then
  echo "error: $REF ($SHA) is not on origin. Push it first." >&2
  exit 1
fi
echo "shipping: $SHA  ($(git log -1 --format=%s "$SHA"))"

if [ "$DRY" = 1 ]; then
  echo "[dry-run] would stream: git archive $SHA | ssh $DEPLOY_HOST (into $APP_DIR-incoming)"
  # shellcheck disable=SC2086
  run_remote --sha="$SHA" $REMOTE_ARGS
  exit
fi

# Take the host-side lock before touching the incoming dir, so a second deploy cannot
# wipe the first one's build dir. The remote half releases it when it ends.
rsh "$PRO; mkdir \"\$APP_DIR.deploy.lock\"" 2>/dev/null ||
  { echo "error: another deploy holds $APP_DIR.deploy.lock (remove it if stale)" >&2; exit 1; }
LOCKED=1
unlock() { [ "$LOCKED" = 1 ] && rsh "$PRO; rmdir \"\$APP_DIR.deploy.lock\"" 2>/dev/null; return 0; }
trap unlock EXIT

echo "uploading source..."
git archive --format=tar "$SHA" |
  rsh "$PRO; rm -rf \"\$APP_DIR-incoming\" && mkdir -p \"\$APP_DIR-incoming\" && tar -x -C \"\$APP_DIR-incoming\""

# From here the remote half owns the lock and releases it itself.
LOCKED=0
ENVS="$ENVS DEPLOY_LOCK_HELD=1"

# shellcheck disable=SC2086
run_remote --sha="$SHA" $REMOTE_ARGS
