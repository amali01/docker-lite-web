#!/usr/bin/env bash
# Runs both installers for real in a throwaway home folder on a spare port, with the mock engine. Takes about a minute.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STORE_DIR="$(cd "$REPO_ROOT" && pnpm store path)"
WORK="$(mktemp -d)"
export HOME="$WORK/home" DOCKLITE_APP_PORT=19410 DOCKLITE_ADAPTER=mock npm_config_store_dir="${STORE_DIR%/v*}"
unset DOCKLITE_INSTALL_ROOT
BIN="$HOME/.local/bin/docklite"
APP="$HOME/.local/share/docklite/app"
CONFIG="$HOME/.local/share/docklite/data/auth-config.json"
BUNDLE="$WORK/bundle"
trap '"$BIN" stop > /dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

mkdir -p "$HOME" "$WORK/bin" "$BUNDLE/node/bin"
printf '#!/bin/sh\necho "$*" >> "%s/notifications"\n' "$WORK" > "$WORK/bin/notify-send"
chmod +x "$WORK/bin/notify-send"
export PATH="$WORK/bin:$PATH"

running() { curl -fsm 2 "http://127.0.0.1:$DOCKLITE_APP_PORT/api/health" > /dev/null 2>&1; }
stopped() { ! running; }
upgrade() { (cd "$BUNDLE" && bash install-portable.sh) > "$WORK/log" 2>&1; }
fails() { ! "$@"; }
check() {
  local what="$1"; shift
  if "$@"; then echo "ok    $what"; else echo "FAIL  $what"; cat "$WORK/log"; exit 1; fi
}
old_version() { [ -f "$APP/OLD" ] && [ ! -e "$APP.old" ] && [ ! -e "$(dirname "$APP")/launcher.old" ]; }
check_refusal() {
  chmod 666 "$CONFIG"
  rm -f "$WORK/notifications"
  check "unsafe login settings are refused" fails "$BIN" start 2> "$WORK/log"
  check "the terminal says how to fix it" grep -q "run: chmod 600 '$CONFIG'\$" "$WORK/log"
  check "the notification points to the terminal" grep -q "run: $BIN start\$" "$WORK/notifications"
  chmod 600 "$CONFIG"
}

check "install from the repo" bash -c 'bash "$1/scripts/install-local.sh" > "$2" 2>&1' _ "$REPO_ROOT" "$WORK/log"
cp -r "$APP" "$BUNDLE/app"
cp "$(command -v node)" "$BUNDLE/node/bin/node"
cp "$REPO_ROOT/public/docklite-icon.svg" "$REPO_ROOT/scripts/install-portable.sh" "$BUNDLE/"

"$BIN" start
check "the installed app starts" running
"$BIN" stop > /dev/null
check_refusal
"$BIN" start
check "portable upgrade of a running app" upgrade
check "it is running again" running
"$BIN" stop > /dev/null
# Its trial start must not open the real Docker: without the mock engine it would fail on this missing socket.
check "portable upgrade of a stopped app" env -u DOCKLITE_ADAPTER DOCKLITE_SYSTEM_DOCKER_SOCKET=/nonexistent \
  bash -c 'cd "$1" && bash install-portable.sh > "$2" 2>&1' _ "$BUNDLE" "$WORK/log"
check "it stays stopped" stopped

check_refusal

touch "$APP/OLD"
echo 'throw new Error("broken build")' > "$BUNDLE/app/server.cjs"
check "a broken upgrade of a stopped app fails" fails upgrade
check "the old version is back" old_version
"$BIN" start
check "a broken upgrade of a running app fails" fails upgrade
check "the old version is back" old_version
check "and running" running

# Ctrl-C twice while a new version hangs and ignores being stopped, over a launcher without setsid as v0.3.0 had it. A background job
# ignores Ctrl-C, hence python.
sed -i 's/setsid nohup/nohup/' "$BIN"
echo 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)' > "$BUNDLE/app/server.cjs"
(cd "$BUNDLE" && exec setsid python3 -c 'import os, signal
signal.signal(signal.SIGINT, signal.SIG_DFL)
os.execvp("bash", ["bash", "install-portable.sh"])') > "$WORK/log" 2>&1 &
installer=$!
until grep -q "Starting the new version" "$WORK/log"; do kill -0 "$installer"; sleep 0.1; done
sleep 1
group="$(ps -o pgid= -p "$installer" | tr -d ' ')"
kill -INT -- "-$group"; sleep 0.4; kill -INT -- "-$group" 2> /dev/null || true
status=0
wait "$installer" || status=$?
check "Ctrl-C ends the upgrade" [ "$status" = 130 ]
check "the old version is back after Ctrl-C twice" old_version
check "and running" running
"$BIN" stop > /dev/null
check "and can be stopped" stopped
