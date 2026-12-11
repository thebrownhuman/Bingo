#!/usr/bin/env bash
# Host half of scripts/deploy.sh. Sent over ssh with `bash -s`; not meant to be run by hand.
#
# Modes: (default) deploy the source already unpacked in $APP_DIR-incoming,
#        --rollback  restore $APP_DIR-prev and the :prev images,
#        --dry-run   read-only checks, then print the steps.
# Other flags: --force (skip the live-games refusal), --sha=<commit>.
#
# Layout on the host:
#   $APP_DIR            live source (compose project $COMPOSE_PROJECT)
#   $APP_DIR-incoming   new source, being built
#   $APP_DIR-prev       previous source, kept for rollback
#   $APP_DIR-failed     the failed attempt after an automatic rollback (for inspection)
#
# Never runs `compose down` (that recreates the network and breaks the realip gateway),
# never touches the data volume, never prints .env.
set -uo pipefail

# The ssh session can die mid-deploy (laptop sleep, wifi). Keep going regardless:
# ignore hangup/broken-pipe (inherited by children) and read the whole script
# before running any of the deploy flow (it lives in main(), called on the last line).
trap '' HUP PIPE

FORCE=0 DRY=0 ROLLBACK=0 SHA=unknown
for a in "$@"; do
  case $a in
    --force) FORCE=1 ;;
    --dry-run) DRY=1 ;;
    --rollback) ROLLBACK=1 ;;
    --sha=*) SHA=${a#--sha=} ;;
    *) echo "unknown argument: $a" >&2; exit 2 ;;
  esac
done

expand() { case $1 in '~'*) printf '%s' "$HOME${1#'~'}" ;; *) printf '%s' "$1" ;; esac; }
APP_DIR=$(expand "${APP_DIR:-$HOME/apps/bingo}"); APP_DIR=${APP_DIR%/}
BACKUP_DIR=$(expand "${BACKUP_DIR:-$HOME/backups/bingo}")
COMPOSE_PROJECT=${COMPOSE_PROJECT:-bingo}
PORT=${PORT:-4011}
PUBLIC_URL=${PUBLIC_URL-https://bingo.shivanshmishra.in/bingo/}
LIVE_WINDOW=${LIVE_WINDOW:-10m}
HEALTH_TRIES=${HEALTH_TRIES:-30}
MIN_FREE_MB=${MIN_FREE_MB:-2048}
NEW_DIR=$APP_DIR-incoming
PREV_DIR=$APP_DIR-prev
FAIL_DIR=$APP_DIR-failed
LOCK_DIR=$APP_DIR.deploy.lock
IMAGES="$COMPOSE_PROJECT-server $COMPOSE_PROJECT-client"
RESTORE_LINE='set_real_ip_from 172.22.0.1;'

log() { printf '== %s\n' "$*"; }
warn() { printf '!! %s\n' "$*" >&2; }
die() { warn "$*"; exit 1; }
dc() { docker compose -p "$COMPOSE_PROJECT" "$@"; }

# Output goes to the terminal and to $APP_DIR.deploy.log (outside the app dir), so the
# result can be read after a disconnect. Real runs only.
if [ "$DRY" = 0 ]; then
  exec > >(tee -a "$APP_DIR.deploy.log") 2>&1
  TEE_PID=$!
  printf '\n===== %s  %s  sha=%s%s =====\n' "$(date '+%F %T')" "$([ "$ROLLBACK" = 1 ] && echo rollback || echo deploy)" "$SHA" "$([ "$FORCE" = 1 ] && echo ' --force')"
fi

HAVE_LOCK=0
cleanup() {
  [ "$HAVE_LOCK" = 1 ] && rmdir "$LOCK_DIR" 2>/dev/null
  if [ -n "${TEE_PID:-}" ]; then
    exec >&- 2>&-
    wait "$TEE_PID" 2>/dev/null
  fi
  return 0
}
trap cleanup EXIT

# ---------------------------------------------------------------- health ----

container_health() { # every container of the project is running and healthy
  local ids id st
  ids=$(dc ps -q) || return 1
  [ -n "$ids" ] || return 1
  for id in $ids; do
    st=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null) || return 1
    case $st in healthy|running) ;; *) return 1 ;; esac
  done
}

wait_for() { # description, command...
  local what=$1 i=0
  shift
  while [ "$i" -lt "$HEALTH_TRIES" ]; do
    if "$@" >/dev/null 2>&1; then log "ok: $what"; return 0; fi
    i=$((i + 1)); sleep 3
  done
  warn "failed: $what (after $HEALTH_TRIES tries)"
  return 1
}

api_ok() {
  local body
  body=$(curl -fsS --max-time 8 "http://127.0.0.1:$PORT/bingo/api/health") || return 1
  [[ $body == *'"ok":true'* ]]
}
public_ok() { curl -fsS --max-time 10 -o /dev/null "$PUBLIC_URL"; }

health_check() {
  wait_for "containers healthy" container_health || return 1
  wait_for "API health via client nginx on :$PORT" api_ok || return 1
  if [ -n "$PUBLIC_URL" ]; then
    wait_for "public URL $PUBLIC_URL" public_ok || return 1
  else
    log "public URL check skipped (PUBLIC_URL empty)"
  fi
}

# -------------------------------------------------------------- rollback ----

do_rollback() { # returns 0 only if the previous version is up and healthy
  [ -d "$PREV_DIR" ] || { warn "no $PREV_DIR to roll back to"; return 1; }
  log "rolling back to $PREV_DIR ($(cat "$PREV_DIR/DEPLOYED_COMMIT" 2>/dev/null || echo 'unknown commit'))"
  local img
  for img in $IMAGES; do
    if docker image inspect "$img:prev" >/dev/null 2>&1; then
      docker tag "$img:prev" "$img:latest" || return 1
    else
      warn "image $img:prev missing; the rollback will rebuild-free reuse what is tagged :latest"
    fi
  done
  rm -rf "$FAIL_DIR"
  if [ -d "$APP_DIR" ]; then mv "$APP_DIR" "$FAIL_DIR" || return 1; fi
  mv "$PREV_DIR" "$APP_DIR" || return 1
  (cd "$APP_DIR" && dc up -d --wait --wait-timeout 180 --no-build) || return 1
  health_check
}

# ---------------------------------------------------------------- checks ----

preflight() {
  log "preflight"
  docker info >/dev/null 2>&1 || die "docker is not reachable for $(id -un)"
  docker compose version >/dev/null 2>&1 || die "docker compose plugin missing"
  [ -d "$APP_DIR" ] || die "app dir $APP_DIR not found"
  [ -f "$APP_DIR/.env" ] || die "$APP_DIR/.env missing (it holds JWT_SECRET; not deploying without it)"
  [ -f "$APP_DIR/docker-compose.override.yml" ] || warn "no docker-compose.override.yml in $APP_DIR (realip override); continuing without it"
  [ -d "$APP_DIR/nginx-local" ] || warn "no nginx-local/ in $APP_DIR; continuing without it"
  command -v curl >/dev/null || die "curl missing"
  local parent free root
  parent=$(dirname "$APP_DIR")
  free=$(df -Pm "$parent" | awk 'NR==2{print $4}')
  [ "${free:-0}" -ge "$MIN_FREE_MB" ] || die "only ${free}MB free in $parent (need $MIN_FREE_MB)"
  root=$(docker info -f '{{.DockerRootDir}}' 2>/dev/null || true)
  if [ -n "$root" ] && [ -d "$root" ]; then
    free=$(df -Pm "$root" 2>/dev/null | awk 'NR==2{print $4}')
    [ -z "$free" ] || [ "$free" -ge "$MIN_FREE_MB" ] || die "only ${free}MB free in $root (need $MIN_FREE_MB)"
  fi
  log "docker ok, .env present, disk ok"
}

live_games_check() {
  log "live games check (socket.io traffic in the last $LIVE_WINDOW, open connections)"
  local cid lines conns last
  cid=$(dc ps -q client 2>/dev/null | head -n1)
  if [ -z "$cid" ]; then
    log "client container not running; nothing to check"
    return 0
  fi
  lines=$(docker logs --since "$LIVE_WINDOW" "$cid" 2>&1 | grep -c 'socket\.io' || true)
  last=$(docker logs --since "$LIVE_WINDOW" "$cid" 2>&1 | grep 'socket\.io' | tail -n1 | grep -o '\[[0-9]\{2\}/[A-Za-z]*/[0-9:]* [+0-9-]*\]' || true)
  # Established connections on the client's port 80, minus loopback (the healthcheck).
  conns=$(docker exec "$cid" netstat -tn 2>/dev/null | awk '$4 ~ /:80$/ && $6=="ESTABLISHED" && $5 !~ /^127\./' | wc -l | tr -d ' ')
  log "saw: $lines socket.io log lines${last:+ (latest $last)}, ${conns:-0} open non-loopback connections"
  if [ "${lines:-0}" -gt 0 ] || [ "${conns:-0}" -gt 0 ]; then
    if [ "$FORCE" = 1 ]; then
      warn "players may be mid-game; continuing because of --force (their connections will drop briefly)"
    else
      die "players look active. A deploy drops everyone's connection for a moment. Retry later or pass --force."
    fi
  else
    log "no recent activity"
  fi
}

# --------------------------------------------------------------- realip -----

sync_realip() { # carry nginx-local over; refresh from the repo copy if it changed
  local repo=$NEW_DIR/client/nginx/cloudflare-realip.conf
  local dep=$NEW_DIR/nginx-local/cloudflare-realip.conf
  [ -f "$dep" ] || return 0
  [ -f "$repo" ] || return 0
  local extra
  extra=$(grep -E '^set_real_ip_from 172\.22\.0\.1;?[[:space:]]*$' "$dep" | head -n1 || true)
  [ -n "$extra" ] || extra=$RESTORE_LINE
  if diff -q <(grep -vE '^set_real_ip_from 172\.22\.0\.1;?[[:space:]]*$' "$dep") "$repo" >/dev/null; then
    log "realip: nginx-local copy matches the repo file (plus the gateway line); kept"
  else
    cp "$repo" "$dep" || return 1
    [ -z "$(tail -c1 "$dep")" ] || printf '\n' >> "$dep"
    printf '%s\n' "$extra" >> "$dep"
    log "realip: repo cloudflare-realip.conf changed; updated nginx-local copy and re-appended '$extra'"
  fi
}

main() {
# ----------------------------------------------------------------- modes ----

take_lock() {
  if [ "${DEPLOY_LOCK_HELD:-0}" != 1 ]; then
    mkdir "$LOCK_DIR" 2>/dev/null || die "another deploy is running (or stale lock: remove $LOCK_DIR)"
  fi
  HAVE_LOCK=1
}

if [ "$ROLLBACK" = 1 ]; then
  [ "$DRY" = 1 ] || take_lock
  preflight
  if [ "$DRY" = 1 ]; then
    log "[dry-run] would: retag $IMAGES :prev -> :latest; move $APP_DIR -> $FAIL_DIR and $PREV_DIR -> $APP_DIR;"
    log "[dry-run]        compose -p $COMPOSE_PROJECT up -d --wait --no-build; health checks"
    if [ -d "$PREV_DIR" ]; then
      log "[dry-run] $PREV_DIR exists ($(cat "$PREV_DIR/DEPLOYED_COMMIT" 2>/dev/null || echo 'no DEPLOYED_COMMIT'))"
    else
      warn "[dry-run] $PREV_DIR does not exist; rollback would fail"
    fi
    exit 0
  fi
  if do_rollback; then log "rollback complete"; exit 0; fi
  die "rollback FAILED; check 'docker compose -p $COMPOSE_PROJECT ps' and $APP_DIR"
fi

[ "$DRY" = 1 ] || take_lock
preflight
live_games_check

if [ "$DRY" = 1 ]; then
  log "[dry-run] would, in order:"
  cat <<EOF
  1. back up the data volume: VOLUME=${COMPOSE_PROJECT}_bingo-data bash scripts/backup-data.sh $BACKUP_DIR  (abort if it fails)
  2. carry .env, docker-compose.override.yml, nginx-local/ from $APP_DIR into $NEW_DIR;
     refresh nginx-local/cloudflare-realip.conf if the repo file changed (re-append $RESTORE_LINE)
  3. tag $IMAGES as :prev
  4. build in $NEW_DIR (compose -p $COMPOSE_PROJECT build); a build failure leaves the live app untouched
  5. move $APP_DIR -> $PREV_DIR, $NEW_DIR -> $APP_DIR
  6. compose -p $COMPOSE_PROJECT up -d --wait (no 'down', volume untouched)
  7. health: containers healthy, http://127.0.0.1:$PORT/bingo/api/health, ${PUBLIC_URL:-<public URL skipped>}
  8. on any failure after 5: automatic rollback to $PREV_DIR and the :prev images, exit non-zero
  9. write DEPLOYED_COMMIT=$SHA, prune dangling images
EOF
  exit 0
fi

[ -d "$NEW_DIR" ] || die "$NEW_DIR missing (source upload did not happen)"
[ -f "$NEW_DIR/docker-compose.yml" ] || die "$NEW_DIR has no docker-compose.yml"
# 1. backup ------------------------------------------------------------------
log "backup -> $BACKUP_DIR"
# Staged copy of the script (the live dir may predate it). It is bash and prints the
# archive path as its last stdout line.
archive=$(export VOLUME="${COMPOSE_PROJECT}_bingo-data"; bash "$NEW_DIR/scripts/backup-data.sh" "$BACKUP_DIR" | tail -n1; exit "${PIPESTATUS[0]}") \
  || die "backup failed; deploy aborted, nothing changed"
if [ ! -s "$archive" ] || ! gzip -t "$archive" 2>/dev/null; then
  die "backup archive '$archive' missing or unreadable; deploy aborted, nothing changed"
fi
log "backup verified: $archive"

# 2. carry over --------------------------------------------------------------
log "carrying over .env, override, nginx-local"
cp -p "$APP_DIR/.env" "$NEW_DIR/.env" || die "cannot copy .env"
[ ! -f "$APP_DIR/docker-compose.override.yml" ] || cp -p "$APP_DIR/docker-compose.override.yml" "$NEW_DIR/" || die "cannot copy override"
[ ! -d "$APP_DIR/nginx-local" ] || { rm -rf "$NEW_DIR/nginx-local"; cp -a "$APP_DIR/nginx-local" "$NEW_DIR/nginx-local" || die "cannot copy nginx-local"; }
sync_realip || die "realip sync failed"

# 3. tag prev ----------------------------------------------------------------
for img in $IMAGES; do
  if docker image inspect "$img:latest" >/dev/null 2>&1; then
    docker tag "$img:latest" "$img:prev" || die "cannot tag $img:prev"
  else
    warn "no $img:latest to tag as :prev (first deploy?)"
  fi
done

# 4. build -------------------------------------------------------------------
log "building (live app still running the old version)"
if ! (cd "$NEW_DIR" && dc build); then
  # A partial build may have re-tagged :latest (server built, client failed). Put the
  # old images back so a later compose up / reboot does not start a half-new stack.
  for img in $IMAGES; do
    if docker image inspect "$img:prev" >/dev/null 2>&1; then docker tag "$img:prev" "$img:latest"; fi
  done
  rm -rf "$NEW_DIR"
  die "build failed; live app untouched, :latest images restored from :prev"
fi

# 5. swap --------------------------------------------------------------------
log "swapping directories"
rm -rf "$PREV_DIR"
mv "$APP_DIR" "$PREV_DIR" || die "cannot move $APP_DIR aside"
if ! mv "$NEW_DIR" "$APP_DIR"; then
  mv "$PREV_DIR" "$APP_DIR"
  die "cannot move new dir into place; restored the old one"
fi

# 6-7. up + health; roll back on any failure ----------------------------------
log "starting (compose up -d --wait; no down, volume untouched)"
ok=1
(cd "$APP_DIR" && dc up -d --wait --wait-timeout 180) || ok=0
if [ "$ok" = 1 ]; then health_check || ok=0; fi

if [ "$ok" = 0 ]; then
  warn "DEPLOY FAILED after the swap; rolling back automatically"
  if do_rollback; then
    die "deploy of $SHA failed and was rolled back; the previous version is serving again. Failed tree: $FAIL_DIR"
  fi
  die "deploy of $SHA failed AND the rollback failed. Investigate now: 'docker compose -p $COMPOSE_PROJECT ps', $APP_DIR, $FAIL_DIR"
fi

# 9. done --------------------------------------------------------------------
printf '%s\n' "$SHA" > "$APP_DIR/DEPLOYED_COMMIT"
docker image prune -f >/dev/null 2>&1 || true   # dangling only, never -a
log "deployed $SHA; previous version kept in $PREV_DIR (rollback: scripts/deploy.sh --rollback)"
}

main
