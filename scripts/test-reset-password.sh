#!/usr/bin/env bash
# End-to-end test of scripts/reset-password.sh on a throwaway local Docker stack
# (DEPLOY_HOST=local). Never touches the live host.
#
# The stack: the real server image, built from server/Dockerfile; the real client nginx config
# (client/nginx) on nginx:1.27-alpine instead of the full Angular build; a fresh volume
# with three seeded players. The script drives reset-password.sh the way the owner
# would, typed input coming on stdin, and checks the result through the real API.
# Everything it creates (containers, volume, image, temp dir) is removed at the end.
#
# Needs docker with compose, and curl. Works in Git Bash with Docker Desktop and on Linux.
# Usage: scripts/test-reset-password.sh        (takes a minute or two)
set -euo pipefail
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'

ROOT=$(cd "$(dirname "$0")/.." && pwd)
PROJECT=bingoreset$$
PORT=${TEST_PORT:-14011}
OLD_PW='old-password-123'
NEW_PW='Fresh pass 456 ok'
NEWER_PW='another-new-789!'
BASE="http://127.0.0.1:$PORT/bingo/api"

# Under Git Bash every path here stays in C:/... form: Docker Desktop and curl don't
# know Git Bash's /tmp or /c/... (and MSYS_NO_PATHCONV stops it translating them).
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
WORK=$(mktemp -d "$(native "${TMPDIR:-/tmp}")/bingo-reset-e2e.XXXXXX")

PASS=0
FAIL=0
OUT=''
ok() { PASS=$((PASS + 1)); printf '  ok   %s\n' "$*"; }
bad() { # also shows the last reset-password.sh output (test passwords only)
  FAIL=$((FAIL + 1)); printf '  FAIL %s\n' "$*"
  printf '%s\n' "$OUT" | tail -n 8 | sed 's/^/       | /'
}
check() { # description, command...
  local what=$1; shift
  if "$@"; then ok "$what"; else bad "$what"; fi
}

dc() { docker compose -p "$PROJECT" --project-directory "$(native "$WORK/app")" -f "$(native "$WORK/app/docker-compose.yml")" "$@"; }

cleanup() {
  dc down -v --remove-orphans >/dev/null 2>&1 || true
  docker image rm "$PROJECT-server" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

# ------------------------------------------------------------------ stack ----

echo "== building the server image ($PROJECT-server)"
# From the repo root, like docker-compose.yml: the image also needs shared/.
docker build -q -t "$PROJECT-server" -f "$(native "$ROOT/server/Dockerfile")" "$(native "$ROOT")" >/dev/null

mkdir -p "$WORK/app/nginx/snippets" "$WORK/tmp" "$WORK/backups"
cp "$ROOT/client/nginx/default.conf" "$WORK/app/nginx/default.conf"
cp "$ROOT/client/nginx/security-headers.conf" "$ROOT/client/nginx/cloudflare-realip.conf" "$WORK/app/nginx/snippets/"
: > "$WORK/app/nginx/snippets/csp.conf"
JWT=$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')
cat > "$WORK/app/docker-compose.yml" <<EOF
services:
  server:
    image: $PROJECT-server
    environment:
      PORT: 3000
      JWT_SECRET: $JWT
    volumes:
      - bingo-data:/app/data
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://127.0.0.1:3000/api/health"]
      interval: 2s
      timeout: 3s
      retries: 30
  client:
    image: nginx:1.27-alpine
    ports:
      - "127.0.0.1:$PORT:80"
    volumes:
      - ./nginx/default.conf:/etc/nginx/conf.d/default.conf:ro
      - ./nginx/snippets:/etc/nginx/snippets:ro
    depends_on:
      server:
        condition: service_healthy
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://127.0.0.1/healthz"]
      interval: 2s
      timeout: 3s
      retries: 30
volumes:
  bingo-data:
EOF

echo "== seeding players"
OLD_HASH=$(docker run --rm --entrypoint node "$PROJECT-server" -e "process.stdout.write(require('bcryptjs').hashSync('$OLD_PW', 10))")
seed() { # username role mustChange tokenVersion
  printf '{"id":"id-%s","username":"%s","passwordHash":"%s","displayName":"%s D","role":"%s","tokenVersion":%s,"mustChangePassword":%s,"games":[],"gamesPlayed":4,"gamesWon":1}' \
    "$1" "$1" "$OLD_HASH" "$1" "$2" "$4" "$3" |
    dc run --rm --no-deps -T --entrypoint sh server -c "cat > /app/data/players/$1.json" >/dev/null 2>&1
}
seed admin super_admin false 0
seed alka player true 2
seed shuvam player false 0

echo "== starting the stack on :$PORT"
dc up -d --wait --wait-timeout 120 >/dev/null 2>&1

# ------------------------------------------------------------------ helpers ----

reset_pw() { # args... ; typed input on stdin. Output in $OUT, exit code in $RC.
  RC=0
  OUT=$(DEPLOY_HOST=local APP_DIR="$WORK/app" COMPOSE_PROJECT="$PROJECT" PORT="$PORT" PUBLIC_URL='' \
    BACKUP_DIR="$WORK/backups" TMPDIR="$WORK/tmp" HEALTH_TRIES=40 \
    bash "$ROOT/scripts/reset-password.sh" "$@" 2>&1) || RC=$?
}
login_status() { # username password -> HTTP status; the reply is kept for last_token
  curl -s -o "$WORK/login.json" -w '%{http_code}' -H 'Content-Type: application/json' \
    --data "{\"username\":\"$1\",\"password\":\"$2\"}" "$BASE/auth/login"
}
last_token() { sed -n 's/.*"token":"\([^"]*\)".*/\1/p' "$WORK/login.json"; }
authed_status() { # token -> HTTP status of an authenticated request
  curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $1" "$BASE/players/alka"
}
player_file() { dc exec -T server cat "/app/data/players/$1.json"; }
started_at() { docker inspect -f '{{.State.StartedAt}}' "$(dc ps -q server)"; }
no_leftovers() { [ -z "$(ls -A "$WORK/tmp")" ] && [ ! -e "$WORK/app.deploy.lock" ]; }
contains() { [[ $1 == *"$2"* ]]; }
lacks() { [[ $1 != *"$2"* ]]; }

# ------------------------------------------------------------------ tests ----

echo "== --list"
reset_pw --list
printf '%s\n' "$OUT" | sed 's/^/       | /'
check "--list exits 0" [ "$RC" = 0 ]
check "--list shows usernames, roles and display names" contains "$OUT" "alka      player       alka D"
# shellcheck disable=SC2016 # a literal bcrypt prefix
check "--list shows no hash" lacks "$OUT" '$2'

echo "== refusals before anything is asked"
reset_pw nobody </dev/null
check "unknown user refused" [ "$RC" != 0 ]
check "unknown user: clear message" contains "$OUT" 'No account named "nobody"'
reset_pw '../admin' </dev/null
check "invalid username refused locally (exit 2)" [ "$RC" = 2 ]

check "old password logs in before the reset" [ "$(login_status alka "$OLD_PW")" = 200 ]
OLD_TOKEN=$(last_token)
check "got a token" [ -n "$OLD_TOKEN" ]
check "old token works before the reset" [ "$(authed_status "$OLD_TOKEN")" != 401 ]
OTHER_BEFORE=$(player_file shuvam)
BEFORE_FILE=$(player_file alka)
BEFORE_START=$(started_at)

echo "== bad input changes nothing"
reset_pw alka <<<$'short\nalso short\nnope\n'
check "too short x3: exit non-zero" [ "$RC" != 0 ]
check "too short: app wording" contains "$OUT" 'Password must be at least 10 characters.'
reset_pw alka <<<"$(printf '%s\n' "$NEW_PW" "different-one-x" "$NEW_PW" "different-two-x" "$NEW_PW" "different-3-xxx")"
check "mismatch x3: exit non-zero" [ "$RC" != 0 ]
check "mismatch: message" contains "$OUT" "don't match"
reset_pw alka <<<"$(printf '%s\n' "$(printf 'a%.0s' $(seq 73))")"
check "73 bytes: too-long wording" contains "$OUT" 'Password is too long (at most 72 bytes'
check "file unchanged after refusals" [ "$(player_file alka)" = "$BEFORE_FILE" ]

echo "== --dry-run"
reset_pw alka --dry-run <<<"$(printf '%s\n' "$NEW_PW" "$NEW_PW")"
check "dry run exits 0" [ "$RC" = 0 ]
check "dry run says nothing changed" contains "$OUT" 'nothing was changed'
check "dry run: file unchanged" [ "$(player_file alka)" = "$BEFORE_FILE" ]
check "dry run: server not restarted" [ "$(started_at)" = "$BEFORE_START" ]
check "dry run: no backup taken" [ -z "$(ls "$WORK/backups"/*.tgz 2>/dev/null)" ]
check "dry run: password never printed" lacks "$OUT" "$NEW_PW"
check "dry run: no temp files or lock left" no_leftovers

echo "== real reset"
reset_pw ALKA <<<"$(printf '%s\n' "$NEW_PW" "$NEW_PW")"
check "reset exits 0" [ "$RC" = 0 ]
check "reset prints the final line" [ "$(printf '%s\n' "$OUT" | tail -n1)" = 'Password for alka reset; old sessions signed out.' ]
check "reset: password never printed" lacks "$OUT" "$NEW_PW"
# shellcheck disable=SC2016 # a literal bcrypt prefix
check "reset: no hash printed" lacks "$OUT" '$2'
check "server was restarted" [ "$(started_at)" != "$BEFORE_START" ]
check "backup archive written" [ -n "$(ls "$WORK/backups"/bingo-data-*.tgz 2>/dev/null)" ]
check "new password logs in" [ "$(login_status alka "$NEW_PW")" = 200 ]
check "old password refused" [ "$(login_status alka "$OLD_PW")" = 401 ]
check "old session signed out (old token refused)" [ "$(authed_status "$OLD_TOKEN")" = 401 ]
AFTER=$(player_file alka)
check "tokenVersion bumped 2 -> 3" contains "$AFTER" '"tokenVersion": 3'
check "mustChangePassword cleared" contains "$AFTER" '"mustChangePassword": false'
check "rest of the account kept" contains "$AFTER" '"gamesPlayed": 4'
check "file still owned by node" [ "$(dc exec -T server stat -c %U /app/data/players/alka.json)" = node ]
check "other accounts untouched" [ "$(player_file shuvam)" = "$OTHER_BEFORE" ]
check "other accounts still log in" [ "$(login_status shuvam "$OLD_PW")" = 200 ]
check "no temp files or lock left" no_leftovers

echo "== live players: asks first"
curl -s -o /dev/null "http://127.0.0.1:$PORT/bingo/socket.io/?EIO=4&transport=polling" || true
reset_pw alka <<<$'n\n'
check "answer N: exit non-zero" [ "$RC" != 0 ]
check "answer N: warned and stopped" contains "$OUT" 'Players look active'
check "answer N: password unchanged" [ "$(login_status alka "$NEW_PW")" = 200 ]
reset_pw alka <<<"$(printf '%s\n' y "$NEWER_PW" "$NEWER_PW")"
check "answer y: reset exits 0" [ "$RC" = 0 ]
check "answer y: newest password logs in" [ "$(login_status alka "$NEWER_PW")" = 200 ]

echo
echo "passed: $PASS  failed: $FAIL"
[ "$FAIL" = 0 ]
