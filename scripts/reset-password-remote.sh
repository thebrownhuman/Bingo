#!/usr/bin/env bash
# Host half of scripts/reset-password.sh. That script uploads this file, backup-data.sh
# and server/scripts/reset-password.js to a temp dir on the host and runs it from there;
# not meant to be run by hand.
#
# Modes:
#   list                           usernames, roles and display names
#   precheck <username>            stdout: "account=<stored spelling>" and "live=0|1"
#   reset <username> [--dry-run]   the new password is the first line of stdin
#
# Logs go to stderr. The password is read once from stdin into a shell variable (never
# exported) and handed to the one-off container on its stdin; it never goes on a command
# line, in the environment or in a log.
#
# The one-off container runs the image and data volume of the live server container,
# as `node`, with no network, a read-only root and no capabilities. Its volume mount is
# read-only except for the real write.
set -uo pipefail

# The ssh session can die mid-run (laptop sleep, wifi). Keep going regardless, so a
# stopped server is always started again: ignore hangup/broken-pipe, and read the whole
# script before running anything (main is called on the last line).
trap '' HUP PIPE
# Harmless on Linux; stops Git Bash rewriting docker's -v paths when DEPLOY_HOST=local.
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'

HERE=$(cd "$(dirname "$0")" && pwd)
expand() { case $1 in '~'*) printf '%s' "$HOME${1#'~'}" ;; *) printf '%s' "$1" ;; esac; }
APP_DIR=$(expand "${APP_DIR:-$HOME/apps/bingo}"); APP_DIR=${APP_DIR%/}
BACKUP_DIR=$(expand "${BACKUP_DIR:-$HOME/backups/bingo}")
COMPOSE_PROJECT=${COMPOSE_PROJECT:-bingo}
PORT=${PORT:-4011}
PUBLIC_URL=${PUBLIC_URL-https://bingo.shivanshmishra.in/bingo/}
LIVE_WINDOW=${LIVE_WINDOW:-10m}
HEALTH_TRIES=${HEALTH_TRIES:-30}
LOCK_DIR=$APP_DIR.deploy.lock   # the deploy lock: no deploy may run while the server is stopped here
TOOL=/opt/bingo-reset/reset-password.js   # where reset-password.js is mounted in the container
TOOL_SRC=$HERE/reset-password.js
# DEPLOY_HOST=local under Git Bash: Docker Desktop needs C:/... rather than /tmp/... paths.
if command -v cygpath >/dev/null 2>&1; then TOOL_SRC=$(cygpath -m "$TOOL_SRC"); fi

log() { printf '== %s\n' "$*" >&2; }
warn() { printf '!! %s\n' "$*" >&2; }
die() { warn "$*"; exit 1; }
dc() { docker compose -p "$COMPOSE_PROJECT" "$@"; }

MODE=${1:-}
ACCOUNT=${2:-}
DRY=0
case $MODE in
  list) [ $# -eq 1 ] || die "usage: list" ;;
  precheck) [ $# -eq 2 ] || die "usage: precheck <username>" ;;
  reset)
    if [ $# -eq 3 ] && [ "$3" = --dry-run ]; then DRY=1; else [ $# -eq 2 ] || die "usage: reset <username> [--dry-run]"; fi ;;
  *) die "unknown mode: '$MODE'" ;;
esac

# ---------------------------------------------------------------- health ----
# Same checks as deploy-remote.sh.

container_health() { # every container of the project is running and healthy
  local ids id st
  ids=$(dc ps -q) || return 1
  [ -n "$ids" ] || return 1
  for id in $ids; do
    st=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null) || return 1
    case $st in healthy|running) ;; *) return 1 ;; esac
  done
}

wait_for() { # tries, description, command...
  local tries=$1 what=$2 i=0
  shift 2
  while [ "$i" -lt "$tries" ]; do
    if "$@" >/dev/null 2>&1; then log "ok: $what"; return 0; fi
    i=$((i + 1)); sleep 3
  done
  warn "failed: $what (after $tries tries)"
  return 1
}

api_ok() {
  local body
  body=$(curl -fsS --max-time 8 "http://127.0.0.1:$PORT/bingo/api/health") || return 1
  [[ $body == *'"ok":true'* ]]
}
public_ok() { curl -fsS --max-time 10 -o /dev/null "$PUBLIC_URL"; }

# ---------------------------------------------------------------- checks ----

LIVE=0
live_games_check() { # same signal as deploy-remote.sh; sets LIVE=1 when players look active
  local cid lines conns last
  cid=$(dc ps -q client 2>/dev/null | head -n1)
  if [ -z "$cid" ]; then
    log "live games: client container not running; nothing to check"
    return 0
  fi
  lines=$(docker logs --since "$LIVE_WINDOW" "$cid" 2>&1 | grep -c 'socket\.io' || true)
  last=$(docker logs --since "$LIVE_WINDOW" "$cid" 2>&1 | grep 'socket\.io' | tail -n1 | grep -o '\[[0-9]\{2\}/[A-Za-z]*/[0-9:]* [+0-9-]*\]' || true)
  # Established connections on the client's port 80, minus loopback (the healthcheck).
  conns=$(docker exec "$cid" netstat -tn 2>/dev/null | awk '$4 ~ /:80$/ && $6=="ESTABLISHED" && $5 !~ /^127\./' | wc -l | tr -d ' ')
  log "live games: ${lines:-0} socket.io log lines in the last $LIVE_WINDOW${last:+ (latest $last)}, ${conns:-0} open non-loopback connections"
  if [ "${lines:-0}" -gt 0 ] || [ "${conns:-0}" -gt 0 ]; then LIVE=1; fi
}

SERVER_CID='' IMAGE='' VOLUME=''
find_server() { # the live server container, and the image and data volume it uses
  docker info >/dev/null 2>&1 || die "docker is not reachable for $(id -un)"
  [ -d "$APP_DIR" ] || die "app dir $APP_DIR not found"
  cd "$APP_DIR" || die "cannot cd to $APP_DIR"
  SERVER_CID=$(dc ps -aq server 2>/dev/null | head -n1)
  [ -n "$SERVER_CID" ] || die "no server container in compose project '$COMPOSE_PROJECT' (is the app deployed?)"
  IMAGE=$(docker inspect -f '{{.Image}}' "$SERVER_CID") || die "cannot inspect the server container"
  VOLUME=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}' "$SERVER_CID")
  [ -n "$VOLUME" ] || die "the server container has no volume at /app/data"
}

tool() { # ro|rw, args...: run reset-password.js in a one-off container (stdin passes through)
  local access=$1
  shift
  docker run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
    --user node -v "$VOLUME:/app/data:$access" -v "$TOOL_SRC:$TOOL:ro" \
    "$IMAGE" node "$TOOL" "$@"
}

# ----------------------------------------------------------------- reset ----

HAVE_LOCK=0 STOPPED=0
cleanup() {
  if [ "$STOPPED" = 1 ]; then
    warn "the server is still stopped; starting it"
    dc start server >&2 || warn "could not start it: run 'docker compose -p $COMPOSE_PROJECT start server' in $APP_DIR"
  fi
  [ "$HAVE_LOCK" = 1 ] && rmdir "$LOCK_DIR" 2>/dev/null
  # A reset owns its upload (this script, backup-data.sh, reset-password.js): the local
  # script hands it over and doesn't remove it, so an ssh drop can't pull the files out
  # from under a reset that keeps going. Only ever the temp dir it was uploaded to.
  case $HERE in */bingo-reset.*) rm -rf -- "$HERE" ;; esac
  return 0
}

start_server() { # start it and wait until it serves again through the client's nginx
  log "starting the server"
  dc start server >&2 || return 1
  STOPPED=0
  wait_for "$HEALTH_TRIES" "containers healthy" container_health || return 1
  if ! wait_for 10 "API via the client nginx on :$PORT" api_ok; then
    # nginx resolves the server's address once; restart it in case that changed.
    warn "restarting the client container so nginx picks up the server's address"
    dc restart client >&2 || return 1
    wait_for "$HEALTH_TRIES" "API via the client nginx on :$PORT" api_ok || return 1
  fi
  if [ -n "$PUBLIC_URL" ]; then
    wait_for "$HEALTH_TRIES" "public URL $PUBLIC_URL" public_ok || return 1
  fi
}

do_reset() {
  local PW='' archive rc=0
  # The password is the only thing on stdin. Read it, then cut stdin off so nothing else can.
  IFS= read -r PW || [ -n "$PW" ] || die "no password on stdin; nothing changed"
  exec </dev/null
  find_server

  # 1. Everything that can refuse, with the server still up and the volume read-only:
  #    the account, the app's password rule, the app's bcrypt. Writes nothing.
  log "checking the account and the new password (server still running, nothing written)"
  printf '%s\n' "$PW" | tool ro reset "$ACCOUNT" --dry-run >&2 || { PW=''; die "nothing changed"; }

  if [ "$DRY" = 1 ]; then
    PW=''
    log "[dry-run] would, in order:"
    cat >&2 <<EOF
  1. take the deploy lock $LOCK_DIR
  2. back up the data volume: VOLUME=$VOLUME bash backup-data.sh $BACKUP_DIR  (abort if it fails)
  3. stop the server (compose -p $COMPOSE_PROJECT stop server)
  4. in a one-off container of image ${IMAGE:7:12}: write the new hash for $ACCOUNT,
     mustChangePassword=false, tokenVersion+1 (temp file + rename)
  5. start the server; health: containers, http://127.0.0.1:$PORT/bingo/api/health, ${PUBLIC_URL:-<public URL skipped>}
EOF
    return 0
  fi

  mkdir "$LOCK_DIR" 2>/dev/null || { PW=''; die "a deploy is running (or a stale lock: remove $LOCK_DIR); nothing changed"; }
  HAVE_LOCK=1

  # 2. Backup.
  log "backup -> $BACKUP_DIR"
  archive=$(export VOLUME; bash "$HERE/backup-data.sh" "$BACKUP_DIR" | tail -n1; exit "${PIPESTATUS[0]}") \
    || { PW=''; die "backup failed; nothing changed"; }
  if [ ! -s "$archive" ] || ! gzip -t "$archive" 2>/dev/null; then
    PW=''; die "backup archive '$archive' missing or unreadable; nothing changed"
  fi
  log "backup verified: $archive"

  # 3. Stop: the server keeps every account in memory and would write its own copy back.
  log "stopping the server"
  STOPPED=1
  if ! dc stop server >&2; then
    PW=''
    start_server || warn "and the server did not come back healthy; check 'docker compose -p $COMPOSE_PROJECT ps'"
    die "could not stop the server; nothing changed"
  fi

  # 4. Write.
  log "writing the new password for $ACCOUNT"
  printf '%s\n' "$PW" | tool rw reset "$ACCOUNT" >&2 || rc=$?
  PW=''

  # 5. Start again, whatever happened.
  if ! start_server; then
    [ "$rc" = 0 ] && die "password changed, but the server is not healthy again; check 'docker compose -p $COMPOSE_PROJECT ps' and $APP_DIR"
    die "password NOT changed, and the server is not healthy again; check 'docker compose -p $COMPOSE_PROJECT ps'"
  fi
  [ "$rc" = 0 ] || die "password NOT changed (the server is running again). Backup: $archive"
  log "done; backup of the previous state: $archive"
}

main() {
  case $MODE in
    list)
      find_server
      tool ro list </dev/null || die "could not list accounts"
      ;;
    precheck)
      local canon
      find_server
      canon=$(tool ro check "$ACCOUNT" </dev/null | tail -n1; exit "${PIPESTATUS[0]}") || exit 1
      live_games_check
      printf 'account=%s\nlive=%s\n' "$canon" "$LIVE"
      ;;
    reset)
      trap cleanup EXIT
      do_reset
      ;;
  esac
}

main
