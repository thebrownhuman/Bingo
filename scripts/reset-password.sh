#!/usr/bin/env bash
# Reset a Bingo account's password on the live host, for when nobody remembers it (the
# app has no sign-up email to recover it with). Only the person typing ever sees the
# new password. Run from the dev machine (Git Bash on Windows, or Linux/macOS), like
# scripts/deploy.sh.
#
# Usage:
#   scripts/reset-password.sh <username> [--dry-run]
#   scripts/reset-password.sh --list
#
#   <username>  the account to reset, any case (see --list)
#   --list      print every account's username, role and display name (never hashes)
#   --dry-run   ask for the password and check it and the account on the host, but
#               back up, stop and write nothing
#
# A real run, on the host: checks the account and the password with the app's own code
# while the server is still up; backs up the data volume; stops the server (it keeps
# every account in memory and would write a stale copy back); in a one-off container
# sets the new bcrypt hash, clears "must change password" and bumps tokenVersion, which
# signs out every old session; starts the server and waits until it is healthy.
# Live parties come back after the restart; if players look active you are asked first.
#
# The password is typed twice at a hidden prompt and travels only on stdin: ssh's, then
# the container's. It never goes on a command line, in an env var, in a log or in shell
# history, and nothing prints it.
#
# Environment (all optional; the same names as scripts/deploy.sh):
#   DEPLOY_HOST      ssh host (default homelab); "local" runs the host half on this machine
#   APP_DIR          app dir on the host (default ~/apps/bingo)
#   COMPOSE_PROJECT  compose project name (default bingo)
#   PORT             host port the client publishes (default 4011)
#   PUBLIC_URL       public URL checked after the restart (default
#                    https://bingo.shivanshmishra.in/bingo/, empty = skip)
#   BACKUP_DIR       backup dir on the host (default ~/backups/bingo)
#   LIVE_WINDOW      how far back socket.io traffic counts as "live" (default 10m)
#   HEALTH_TRIES     health check attempts, 3 s apart (default 30)
set -euo pipefail

ACCOUNT=''
LIST=0
DRY=0
for arg in "$@"; do
  case $arg in
    --list) LIST=1 ;;
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,/^set -e/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "unknown option: $arg" >&2; exit 2 ;;
    *)
      [ -z "$ACCOUNT" ] || { echo "one username at a time" >&2; exit 2; }
      ACCOUNT=$arg ;;
  esac
done
if [ "$LIST" = 1 ]; then
  [ -z "$ACCOUNT" ] && [ "$DRY" = 0 ] || { echo "--list takes no username and no --dry-run" >&2; exit 2; }
elif [ -z "$ACCOUNT" ]; then
  echo "usage: scripts/reset-password.sh <username> [--dry-run] | --list   (--help for more)" >&2
  exit 2
elif ! [[ $ACCOUNT =~ ^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{2,31}$ ]]; then
  echo "'$ACCOUNT' is not a valid username (see --list)" >&2
  exit 2
fi

DEPLOY_HOST=${DEPLOY_HOST:-homelab}
APP_DIR=${APP_DIR:-'~/apps/bingo'}
HERE=$(cd "$(dirname "$0")" && pwd)
TOOL_DIR=$(cd "$HERE/../server/scripts" && pwd)

die() { printf 'error: %s\n' "$*" >&2; exit 1; }

# Run a command string on the host (stdin passes through).
rsh() {
  if [ "$DEPLOY_HOST" = local ]; then
    bash -c "$1"
  else
    ssh -o BatchMode=yes "$DEPLOY_HOST" "$1"
  fi
}

# Settings forwarded to the host half (values only; never the password).
ENVS="APP_DIR=$(printf %q "$APP_DIR")"
for v in COMPOSE_PROJECT PORT BACKUP_DIR LIVE_WINDOW HEALTH_TRIES; do
  if [ -n "${!v+x}" ]; then ENVS="$ENVS $v=$(printf %q "${!v}")"; fi
done
if [ -n "${PUBLIC_URL+x}" ]; then ENVS="$ENVS PUBLIC_URL=$(printf %q "$PUBLIC_URL")"; fi

# Upload the host half, the backup script and the account tool to a fresh temp dir.
# They come from this checkout, so the reviewed versions run whatever the host has.
# shellcheck disable=SC2016  # the single-quoted part expands on the host, on purpose
REMOTE_DIR=$(
  tar -cf - -C "$HERE" reset-password-remote.sh backup-data.sh -C "$TOOL_DIR" reset-password.js |
    rsh 'd=$(mktemp -d "${TMPDIR:-/tmp}/bingo-reset.XXXXXX") && tar -xf - -C "$d" && chmod 755 "$d" && chmod 644 "$d"/* && printf "%s\n" "$d"'
) || die "could not upload the reset scripts to $DEPLOY_HOST"
case $REMOTE_DIR in */bingo-reset.*) ;; *) die "unexpected temp dir from $DEPLOY_HOST: '$REMOTE_DIR'" ;; esac
# Until the reset starts; from then on the host half removes it itself when it ends,
# even if this ssh session drops first (see cleanup in reset-password-remote.sh).
UPLOAD_HANDED_OVER=0
remove_upload() { [ "$UPLOAD_HANDED_OVER" = 1 ] || rsh "rm -rf $(printf %q "$REMOTE_DIR")" </dev/null || true; }
trap remove_upload EXIT

remote() { # mode args...: run the host half; stdin passes through
  local args='' a
  for a in "$@"; do args="$args $(printf %q "$a")"; done
  rsh "export $ENVS; bash $(printf %q "$REMOTE_DIR/reset-password-remote.sh")$args"
}

echo "host: $DEPLOY_HOST   app dir: $APP_DIR"

if [ "$LIST" = 1 ]; then
  remote list </dev/null
  exit
fi

# Check the account and look for live games before asking for anything.
info=$(remote precheck "$ACCOUNT" </dev/null) || die "nothing changed"
CANON=$(printf '%s\n' "$info" | sed -n 's/^account=//p')
LIVE=$(printf '%s\n' "$info" | sed -n 's/^live=//p')
[ -n "$CANON" ] || die "the host did not confirm the account; nothing changed"

if [ "$LIVE" = 1 ]; then
  echo "!! Players look active right now. Resetting restarts the server: everyone's connection" >&2
  echo "!! drops for a few seconds and live parties come back after it." >&2
  if [ "$DRY" = 0 ]; then
    read -rp "Reset $CANON's password anyway? [y/N] " answer || answer=''
    case $answer in y|Y|yes|YES|Yes) ;; *) echo "Nothing changed."; exit 1 ;; esac
  fi
fi

# The app's rule (server/src/auth/passwordRules.ts), checked here first so a typo costs
# nothing; the host checks again with the app's own code before anything changes.
MIN_CHARS=10
MAX_BYTES=72
byte_length() { local LC_ALL=C; printf '%s' "${#1}"; }

PW=''
for attempt in 1 2 3; do
  IFS= read -rsp "New password for $CANON: " PW || { echo >&2; die "no password given; nothing changed"; }
  echo >&2
  if [ "${#PW}" -lt "$MIN_CHARS" ]; then
    echo "Password must be at least $MIN_CHARS characters." >&2
  elif [ "$(byte_length "$PW")" -gt "$MAX_BYTES" ]; then
    echo "Password is too long (at most $MAX_BYTES bytes, about $MAX_BYTES plain characters)." >&2
  else
    IFS= read -rsp "Same password again: " again || { echo >&2; die "no password given; nothing changed"; }
    echo >&2
    if [ "$PW" = "$again" ]; then
      again=''
      break
    fi
    again=''
    echo "The two passwords don't match." >&2
  fi
  PW=''
  [ "$attempt" -lt 3 ] || die "no valid password after 3 tries; nothing changed"
done

mode_args=(reset "$ACCOUNT")
[ "$DRY" = 0 ] || mode_args+=(--dry-run)
# printf is a shell builtin: the password goes down the pipe, never on a command line.
UPLOAD_HANDED_OVER=1
if printf '%s\n' "$PW" | remote "${mode_args[@]}"; then
  PW=''
  if [ "$DRY" = 1 ]; then
    echo "Dry run: $CANON and the new password check out; nothing was changed."
  else
    echo "Password for $CANON reset; old sessions signed out."
  fi
else
  PW=''
  die "see the messages above"
fi
